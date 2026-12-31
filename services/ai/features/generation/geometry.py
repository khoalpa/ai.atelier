"""Conservative single-object checks for SD 3.5. No extra GPU models."""
import re

import cv2
import numpy as np


def subject(prompt):
    text = prompt.casefold()
    if re.search(r'close[- ]?up|macro|cropped|detail shot|cận cảnh|đặc tả', text):
        return None
    for kind, pattern in (
        ('glasses', r'eyeglasses|spectacles|reading glasses|round glasses|kính mắt|mắt kính|kính cận'),
        ('chair', r'chair|ghế'),
        ('bicycle', r'bicycle|bike|xe đạp'),
        ('teapot', r'teapot|ấm trà'),
        ('product', r'product photo\w*|studio product|entire object|full object|ảnh sản phẩm')
    ):
        if re.search(r'\b(?:'+pattern+r')\b',text):
            return kind
    return None


def parts(mask, minimum):
    stats = cv2.connectedComponentsWithStats(mask.astype('uint8'))[2][1:]
    return sorted((tuple(map(int,s)) for s in stats if s[4]>=minimum),key=lambda s:-s[4])


def oblique(prompt):
    return bool(re.search(r'three[ -]quarter|3\s*/\s*4|ba phần tư|góc nghiêng|45\s*(?:degrees?|°|độ)',prompt.casefold()))


def lens_pair(gray):
    """Search for enclosed, roughly elliptical openings across contrast levels."""
    h,w=gray.shape
    for threshold in (43,64,85,105,125,145):
        dark = cv2.morphologyEx((gray<threshold).astype('uint8'),cv2.MORPH_CLOSE,
                                np.ones((3,3),np.uint8))
        boxes = [s for s in parts(1-dark,.011*w*h)
                 if min(s[0],s[1],w-s[0]-s[2],h-s[1]-s[3])>2
                 and .42<s[2]/s[3]<1.7 and .48<s[4]/(s[2]*s[3])<.94]
        for i,l in enumerate(boxes[:5]):
            for r in boxes[i+1:6]:
                if (abs(l[0]+l[2]/2-r[0]-r[2]/2)>.86*max(l[2],r[2])
                        and abs(l[1]+l[3]/2-r[1]-r[3]/2)<.78*max(l[3],r[3])
                        and min(l[3],r[3])>.55*max(l[3],r[3])):
                    return sorted((l,r)),dark
    return [],None


def check(image, kind, prompt):
    rgb = np.asarray(image.convert('RGB'))
    scale = 512/max(rgb.shape[:2])
    rgb = cv2.resize(rgb,None,fx=scale,fy=scale,interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(rgb,cv2.COLOR_RGB2GRAY)
    h,w = gray.shape
    issues = []
    def interior(box):
        x,y,a,b,_ = box
        return min(x,y,w-x-a,h-y-b)>3

    edges = cv2.Canny(cv2.GaussianBlur(gray,(5,5),1),40,100)
    groups = parts(cv2.morphologyEx(edges,cv2.MORPH_CLOSE,np.ones((5,5),np.uint8)),400)
    if not groups:
        return ['missing-outline']
    # A studio backdrop has a consistent rim. A textured scene often has
    # unrelated contours terminating at the border, so abstain in that case.
    rim = np.concatenate([gray[0],gray[-1],gray[:,0],gray[:,-1]])
    if (np.percentile(rim,75)-np.percentile(rim,25)<35 or
            (kind=='bicycle' and groups[0][2]>=w-2)) and not interior(groups[0]):
        issues.append('crop')
    if kind=='bicycle' and re.search(r'side view|in profile|nhìn ngang|nhìn từ bên',prompt.casefold()):
        circles = cv2.HoughCircles(cv2.GaussianBlur(gray,(7,7),2),cv2.HOUGH_GRADIENT,
                                    1.2,minDist=.28*w,param1=120,param2=36,
                                    minRadius=int(.09*w),maxRadius=int(.27*w))
        wheels = [] if circles is None else [c for c in circles[0] if c[1]>.45*h]
        if not any(abs(x-u)>.32*w and abs(y-v)<.13*h and min(r,s)>.58*max(r,s)
                   for x,y,r in wheels for u,v,s in wheels):
            issues.append('wheel-pair')
    if kind=='chair' and np.median(rim)>170:
        _,silhouette = cv2.threshold(gray,0,255,cv2.THRESH_BINARY_INV+cv2.THRESH_OTSU)
        x,y,a,b,_ = groups[0]
        counts = []
        for fraction in np.arange(.65,.82,.02):
            row = y+int(b*fraction)
            strips = parts(silhouette[row:row+3,x:x+a],max(5,a//30))
            counts.append(sum(s[2]>=max(3,a//65) for s in strips))
        shape = silhouette[y:y+b,x:x+a]>0
        if oblique(prompt) and a>1:
            # Front feet line up even if shadows or a shifted backrest make
            # the bounding box a poor axis for a symmetry test.
            feet = np.where(shape,np.arange(b)[:,None],0).max(0)
            level = abs(feet[:a//2].max()-feet[a//2:].max())<.035*b
            asymmetric = (shape^shape[:,::-1]).sum()/max(1,shape.sum())
            if asymmetric<.4 or (level and asymmetric<.75):
                issues.append('front-view')
        four = re.search(r'\b(four|4|bốn)\b',prompt.casefold())
        if four and sum(n>4 for n in counts)>=3:
            issues.append('extra-legs')
        elif four and max(counts)<4:
            issues.append('hidden-legs')
    if kind=='glasses':
        lenses,dark = lens_pair(gray)
        if len(lenses)!=2:
            issues.append('lens-count')
        else:
            l,r = lenses
            ratio = min(l[4],r[4])/max(l[4],r[4])
            if ratio<.42:
                issues.append('uneven-lenses')
            if oblique(prompt) and ratio>.79 and abs(l[1]+l[3]/2-r[1]-r[3]/2)<.13*max(l[3],r[3]):
                issues.append('front-view')
            if re.search(r'round|tròn',prompt.casefold()):
                # A folded temple can split a lens into two connected regions.
                # Verify the projected lens centres against independent rim arcs.
                arcs = cv2.HoughCircles(cv2.GaussianBlur(gray,(7,7),2),cv2.HOUGH_GRADIENT,
                                         1.2,minDist=.22*w,param1=120,param2=36,
                                         minRadius=int(.075*w),maxRadius=int(.27*w))
                rims = []
                for x,y,a,b,_ in lenses:
                    candidates = [] if arcs is None else [
                        (u,v,s) for u,v,s in arcs[0] if abs(u-x-a/2)<.32*a and
                        abs(v-y-b/2)<.65*b and .32*a<s<.84*a]
                    if candidates:
                        rims.append(candidates[0])
                if len(rims)==2:
                    (u,v,s),(i,j,k) = rims
                    if oblique(prompt) and abs(v-j)<.20*max(s,k) and min(s,k)>.78*max(s,k):
                        if 'front-view' not in issues:
                            issues.append('front-view')
                    if any(abs(cy-y-b/2)>.34*rad for (_,cy,rad),(_,y,_,b,_) in zip(rims,lenses)):
                        issues.append('split-lens')
            if r[0]>l[0]+l[2]:
                bridge = dark[max(l[1],r[1]):min(l[1]+l[3],r[1]+r[3]),l[0]+l[2]:r[0]]
                if bridge.size and bridge.any(0).mean()<.8:
                    issues.append('bridge')
            for x,y,a,b,_ in lenses:
                roi = edges[y+b//5:y+b*4//5,x+a//6:x+5*a//6]
                lines = cv2.HoughLinesP(roi,1,np.pi/180,threshold=max(15,a//5),
                                        minLineLength=.42*a,maxLineGap=6)
                if lines is not None and any(abs(q-r)>.38*a for q,_,r,_ in lines[:,0]):
                    issues.append('lens-crossing')
                    break
            for x,y,a,b,area in parts(dark,.002*w*h)[1:]:
                if interior((x,y,a,b,area)) and a>1.6*b and y+b<=max(s[1] for s in lenses) and area<.35*a*b:
                    issues.append('detached-arm')
                    break
    if kind=='teapot' and re.search(r'\bred\b|đỏ',prompt.casefold()):
        hue,sat,_ = cv2.split(cv2.cvtColor(rgb,cv2.COLOR_RGB2HSV))
        red = ((sat>95)&((hue<9)|(hue>170))).astype('uint8')
        red = cv2.morphologyEx(red,cv2.MORPH_CLOSE,np.ones((7,7),np.uint8))
        bodies = parts(red,.045*w*h)
        if bodies:
            x,y,a,b,_ = bodies[0]
            if not any(x<=u and u+c<=x+a and y<=v and v+d<=y+b and
                       abs(u+c/2-x-a/2)>.18*a for u,v,c,d,_ in parts(1-red,.006*w*h)):
                issues.append('handle')
    return issues


def retry_hint(kind, prompt='', attempt=1):
    from ...prompting.catalog import RUNTIME_DEFAULTS, read_catalog
    hints = {**RUNTIME_DEFAULTS['geometryRetry'], **read_catalog().get('geometryRetry', {})}
    if oblique(prompt) and kind in ('chair','glasses'):
        direction = 'left' if attempt==1 else 'right'
        for side,word in (('left','trái'),('right','phải')):
            if re.search(rf'\b({side}|{word})\b',prompt.casefold()):
                direction = side
                break
        key = 'chairOblique' if kind=='chair' else 'glassesOblique' if attempt==1 else 'glassesSecond'
        margins = 'white' if 'on white' in prompt.casefold() else 'clear'
        return hints[key].replace('{direction}', direction).replace('{margins}', margins)
    return ' '.join(filter(None, [hints['base'], hints.get(kind)]))


def retry_negative(kind):
    from ...prompting.catalog import RUNTIME_DEFAULTS, read_catalog
    hints = {**RUNTIME_DEFAULTS['geometryRetry'], **read_catalog().get('geometryRetry', {})}
    return ', '.join(filter(None, [hints['negative'], hints['negativeGlasses' if kind=='glasses' else 'negativeChair']]))
