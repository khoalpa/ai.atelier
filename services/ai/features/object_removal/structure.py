"""Conservative CPU geometry guards for object removal, in source coordinates."""
import cv2
import numpy as np
from PIL import Image


def resolve_surface(source, mask, choice):
    """Use only visible context and mask geometry. Never infer semantic identity."""
    if choice in ("fine", "geometry", "fabric", "table", "scene"):
        return choice
    if choice != "auto" or mask.getbbox() is None:
        return "default"
    l, t, r, b = mask.getbbox()
    box = (max(0,l-48), max(0,t-48), min(source.width,r+48), min(source.height,b+48))
    selected = np.asarray(mask.crop(box)) > 16
    if selected.sum() < 100 or not cv2.erode(selected.astype("uint8"), np.ones((7,7),"uint8")).any():
        return "fine"
    gray = cv2.cvtColor(np.asarray(source.crop(box)), cv2.COLOR_RGB2GRAY)
    edges = cv2.Canny(gray, 48, 120)
    edges[cv2.dilate(selected.astype("uint8"), np.ones((7,7),"uint8")) > 0] = 0
    lines = cv2.HoughLinesP(edges, 1, np.pi/180, 32, minLineLength=40, maxLineGap=3)
    return "geometry" if lines is not None and len(lines) >= 2 else "scene"


def _margin(rgb, selected, depth):
    """Keep continuous fabric from the outside up to the first contrasting edge."""
    keep = np.zeros_like(selected)
    for axis in (0, 1):
        for sign in (-1, 1):
            mask = np.swapaxes(selected, axis, 0)[::sign]
            colors = np.swapaxes(rgb, axis, 0)[::sign]
            out = np.swapaxes(keep, axis, 0)[::sign]
            y, x = np.where(mask[1:] & ~mask[:-1])
            anchor = colors[y, x].astype(np.int16)
            active = y >= 3
            active &= np.max(abs(colors[np.maximum(y-3,0), x] - anchor), axis=1) < 22
            for step in range(1, depth + 2):
                yy = np.minimum(y + step, len(mask)-1)
                active &= mask[yy, x]
                delta = np.max(abs(colors[yy, x] - anchor), axis=1)
                hit = active & (delta >= 38)
                if step >= 5:
                    for offset in range(1, step-1):
                        out[y[hit]+offset, x[hit]] = True
                active &= delta < 38
                if not active.any():
                    break
    return cv2.morphologyEx(keep.astype('uint8'), cv2.MORPH_OPEN, np.ones((3,3), 'uint8')) > 0


def _bridges(gray, mask, gap, lines):
    """Require matching line profiles on both sides of a short occlusion."""
    if lines is None:
        return []
    h, w = mask.shape
    found = []
    segments = lines.reshape(-1, 2, 2)
    lengths = np.linalg.norm(segments[:, 1]-segments[:, 0], axis=1)
    for i in np.argsort(-lengths)[:300]:
        if lengths[i] < 10:
            break
        for a, b in (segments[i], segments[i, ::-1]):
            direction = (b-a)/lengths[i]
            normal = np.array([-direction[1], direction[0]])
            points = b + np.arange(-9, gap+18)[:, None]*direction
            grid = np.rint(points[:, None] + np.arange(-4, 5)[:, None]*normal).astype(int)
            x, y = grid.transpose(2, 0, 1)
            valid = ((x>=0)&(x<w)&(y>=0)&(y<h)).all(axis=1)
            x, y = x.clip(0,w-1), y.clip(0,h-1)
            inside = mask[y[:,4], x[:,4]]
            hits = np.flatnonzero(inside)
            if not len(hits) or not 6 <= hits[0] <= 17:
                continue
            start = hits[0]
            ends = np.flatnonzero(~inside[start:])
            if not len(ends) or not 3 <= ends[0] <= gap:
                continue
            end = start + ends[0]
            if end+6 > len(points) or not valid[start-6:end+6].all():
                continue
            if mask[y[start-6:start], x[start-6:start]].any() or mask[y[end:end+6], x[end:end+6]].any():
                continue
            left = np.median(gray[y[start-6:start], x[start-6:start]], axis=0)
            right = np.median(gray[y[end:end+6], x[end:end+6]], axis=0)
            if min(np.ptp(left), np.ptp(right)) < 12 or np.corrcoef(left,right)[0,1] < .88:
                continue
            if abs(left.mean()-right.mean()) > 24:
                continue
            center = points[start:end].mean(axis=0)
            if all(np.linalg.norm(center-other[0]) > 8 for other in found):
                found.append((center, x[start-6:end+6], y[start-6:end+6]))
    return found


def _continuous_fabric(rgb, selected, depth):
    """Follow a chromatic outer layer through folds, ignoring luminance changes."""
    mask = selected.astype(np.uint8)
    distance = cv2.distanceTransform(mask, cv2.DIST_L2, 5)
    core = distance > max(10, depth * .7)
    ring = cv2.dilate(mask, np.ones((19, 19), np.uint8)) > mask
    if core.sum() < 100 or ring.sum() < 100:
        return np.zeros_like(selected)
    ab = cv2.cvtColor(cv2.medianBlur(rgb, 3), cv2.COLOR_RGB2LAB)[:, :, 1:].astype(np.float32) - 128
    # Find the most common saturated hue outside the selection. Do not infer
    # clothing from a warm skin-like color or from a nearly neutral surface.
    def candidates(values):
        a, b = values.T
        return (np.hypot(a, b) >= 8) & ~((a >= 2) & (b >= 3))

    outer = ab[ring]
    hues = outer[candidates(outer)]
    if len(hues) < .18 * len(outer):
        return np.zeros_like(selected)
    bins, counts = np.unique(np.rint(hues / 6), axis=0, return_counts=True)
    peak = bins[counts.argmax()] * 6
    close = hues[np.linalg.norm(hues - peak, axis=1) < 7]
    if len(close) < .15 * len(outer):
        return np.zeros_like(selected)
    color = np.median(close, axis=0)
    axis = color / np.linalg.norm(color)
    projection = ab @ axis
    if np.median(projection[core]) > np.linalg.norm(color) * .35:
        return np.zeros_like(selected)
    similar = (projection >= max(3, np.linalg.norm(color)*.38)) & (
        np.abs(ab[:,:,0]*axis[1] - ab[:,:,1]*axis[0]) < 9)
    reachable = similar & (ring | (selected & (distance <= depth * 1.6)))
    _, labels = cv2.connectedComponents(reachable.astype(np.uint8))
    support = np.bincount(labels[ring], minlength=int(labels.max()) + 1)
    support[0] = 0
    cloth = (support[labels] >= 36) & selected
    # Fill narrow dark stitching and antialiased gaps only within the fabric.
    cloth = cv2.morphologyEx(cloth.astype(np.uint8), cv2.MORPH_CLOSE,
                             np.ones((5, 5), np.uint8)) > 0
    return cloth & selected


def plan_structure(source, mask, protected, options, fill, expand=24):
    level = options.get("level", "balanced")
    if level not in ("light", "balanced", "high"):
        level = "balanced"
    box = mask.getbbox()
    box = (max(0,box[0]-80), max(0,box[1]-80), min(source.width,box[2]+80), min(source.height,box[3]+80))
    rgb = np.asarray(source.crop(box))
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    selected = np.asarray(mask.crop(box)) > 16
    seams = options.get("seams", True)
    contours = options.get("contours", True)
    edges = cv2.Canny(gray, 24 if seams else 80, 60 if seams else 160)
    if not contours:
        edges[cv2.Canny(gray, 80, 160)>0] = 0
    if not seams and not contours:
        edges[:] = 0
    near = cv2.dilate(selected.astype('uint8'), np.ones((9,9),'uint8')) > 0
    # A single noisy pixel should not promote the whole selection.
    contact = (edges>0) & near & ~selected
    crossing = bool(contact.sum() >= 6 and cv2.boxFilter(
        contact.astype('uint8'), -1, (9,9), normalize=False).max() >= 6)
    effective = "high" if level == "balanced" and crossing else level
    radius, depth, gap = {"light":(1,0,16), "balanced":(2,16,26), "high":(3,32,40)}[effective]
    if options.get("surface") == "geometry" and level != "light":
        gap = 96 if level == "high" else 64
    # Never reclaim the painted interior on ordinary background removal.
    inner = np.zeros_like(selected)
    reclaim = contours and depth and fill == "reconstruct_body"
    lines = None
    if (seams or reclaim) and min(gray.shape) >= 12:
        lines = cv2.createLineSegmentDetector().detect(gray)[0]
    if reclaim and lines is not None:
        inner = _margin(cv2.medianBlur(rgb,11), selected, depth)
        # Only reclaim margins supported by a segment continuing outside.
        support = np.zeros(selected.shape, np.uint8)
        for a,b in lines.reshape(-1,2,2):
            length = np.linalg.norm(b-a)
            if length < 12:
                continue
            u = (b-a)/length
            x,y = np.rint(np.linspace(a-u*9,b+u*9,32)).astype(int).T
            hit = selected[y.clip(0,len(gray)-1),x.clip(0,gray.shape[1]-1)]
            if hit.sum() >= 6 and (~hit).sum() >= 5:
                cv2.line(support,tuple(np.rint(a).astype(int)),tuple(np.rint(b).astype(int)),1,24)
        inner &= support > 0
        if inner.sum() > .45 * selected.sum():
            inner[:] = False
    fabric_guard = np.zeros_like(selected)
    if reclaim:
        fabric = _continuous_fabric(rgb, selected, depth)
        if fabric.any():
            _, original, areas, _ = cv2.connectedComponentsWithStats(selected.astype(np.uint8))
            covered = np.bincount(original[inner | fabric], minlength=len(areas))
            fabric &= (covered < .75 * areas[:, 4])[original]
            inner |= fabric
            # Block expansion around a curved hem even where its contrast drops.
            fabric_guard = (cv2.dilate(fabric.astype(np.uint8), np.ones((17,17), np.uint8)) > 0) & ~selected
            # Ignore only tiny fragments split off by the new fabric guard.
            # Independently painted small objects must remain editable.
            _, parts, sizes, _ = cv2.connectedComponentsWithStats((selected & ~inner).astype(np.uint8))
            tiny = (sizes[parts, 4] <= 96) & (areas[original, 4] > 2000)
            inner |= tiny & selected & (parts != 0)
    outside = (edges>0) & ~selected
    guard = cv2.dilate(outside.astype('uint8'), np.ones((2*radius+1,)*2,'uint8')) > 0
    guard = (guard & ~selected) | inner | fabric_guard
    guard &= cv2.dilate(selected.astype('uint8'), np.ones((2*expand+1,)*2,'uint8')) > 0
    locked = Image.new("L", source.size)
    locked.paste(Image.fromarray(guard.astype('uint8')*255), box)
    if protected is not None:
        locked = Image.fromarray(np.maximum(np.asarray(locked),np.asarray(protected)))
    reduced = np.array(mask)
    reduced[np.asarray(locked)>16] = 0
    bridges = _bridges(gray, selected & ~inner, gap, lines) if seams else []
    info = dict(level=level, effectiveLevel=effective, protectedPixels=int(guard.sum()),
                interiorPixels=int(inner.sum()), bridges=len(bridges))
    preview = None
    if options.get("preview"):
        overlay = rgb.copy()
        overlay[guard] = (45,210,150)
        for _, x, y in bridges:
            overlay[y[:,4],x[:,4]] = (255,180,30)
        preview = Image.fromarray(overlay)
        preview.thumbnail((900,900))
    return Image.fromarray(reduced), locked, (box, bridges, info, options.get("repair",True)), preview


def repair_structure(source, result, editable, plan):
    box, bridges, info, repair = plan
    if not bridges:
        return result, dict(info, repaired=0, checked=0, initialError=None, error=None)
    src = np.asarray(source.crop(box))
    dst = np.array(result.crop(box))
    allowed = np.asarray(editable.crop(box)) > 16
    before, after, repaired = [], [], 0
    for _, x, y in bridges:
        left = np.median(src[y[:6],x[:6]],axis=0)
        right = np.median(src[y[-6:],x[-6:]],axis=0)
        if np.abs(left-right).mean() > 22:
            continue
        target = np.linspace(left,right,len(x)-12+2)[1:-1]
        x, y = x[6:-6], y[6:-6]
        valid = allowed[y,x]
        if not valid.any():
            continue
        current = dst[y,x]
        error = np.abs(current-target).mean(axis=2)
        before.append(float(error[valid].mean()))
        # Reject a different surface. Feather only across the seam normal.
        if repair and 3 < before[-1] < 45:
            weight = np.array([0,.3,.75,1,1,1,.75,.3,0])[None,:,None]
            patch = np.rint(current*(1-weight)+target*weight).astype('uint8')
            dst[y[valid],x[valid]] = patch[valid]
            repaired += 1
        after.append(float(np.abs(dst[y,x]-target)[valid].mean()))
    if repaired:
        result = result.copy()
        result.paste(Image.fromarray(dst),box)
    return result, dict(info, repaired=repaired, checked=len(after),
                        initialError=round(float(np.mean(before)),3) if before else None,
                        error=round(float(np.mean(after)),3) if after else None)
