"""Fit an opaque textile insert to a selected plain inner garment."""
import cv2
import numpy as np
from PIL import Image


def textile_mask(source, selection, protected):
    # Fit chroma rather than brightness so the same cloth stays selected in shadow.
    region = np.asarray(selection) > 16
    if protected is not None:
        region &= np.asarray(protected) <= 16
    if not region.any():
        raise ValueError("Hãy chọn vùng vải bên trong.")
    rgb = np.asarray(source, dtype=np.float32)
    chroma = rgb - rgb.mean(axis=2, keepdims=True)
    center = np.median(chroma[region], axis=0)
    difference = np.linalg.norm(chroma - center, axis=2)
    near = cv2.dilate(region.astype('uint8'), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (19, 19)))
    candidate = (near > 0) & (difference < 11)
    if protected is not None:
        candidate &= np.asarray(protected) <= 16
    _, labels = cv2.connectedComponents(candidate.astype('uint8'))
    hits = np.bincount(labels[region].ravel(), minlength=int(labels.max())+1)
    fabric = candidate & (hits[labels] >= 4)
    if fabric.sum() < region.sum() * .45:
        raise ValueError("Hãy chọn riêng lớp vải trơn, tránh ve áo và khăn.")
    return Image.fromarray(fabric.astype('uint8') * 255)


def apply_navy_textile(source, generated, mask):
    # Keep the opaque weave, folds and occlusion of the source garment. Only
    # transfer bounded fabric detail from the model, never its silhouette.
    src = np.asarray(source)
    area = np.asarray(mask) > 0
    x0, y0, x1, y1 = mask.getbbox()
    box = np.s_[y0:y1, x0:x1]
    inside = area[box]
    luma = cv2.cvtColor(src[box], cv2.COLOR_RGB2GRAY).astype(np.float32)
    sample = cv2.cvtColor(np.asarray(generated)[box], cv2.COLOR_RGB2GRAY).astype(np.float32)
    detail = sample - cv2.GaussianBlur(sample, (0, 0), 2)
    shade = (luma - np.median(luma[inside])) * .55 + np.clip(detail, -10, 10) * .65
    cloth = np.clip(shade[..., None] + [43, 65, 98], 8, 245)
    alpha = cv2.GaussianBlur(inside.astype(np.float32), (3, 3), .55, borderType=cv2.BORDER_CONSTANT)
    alpha = np.minimum(1, alpha * 1.08)[..., None]
    result = src.copy()
    patch = result[box]
    patch[inside] = np.rint(cloth * alpha + src[box] * (1-alpha))[inside].astype('uint8')
    return finish_textile_edge(source, Image.fromarray(result), mask), Image.new('L', source.size), {
        'method': 'opaque-navy-textile', 'fabricPixels': int(area.sum())}


def finish_textile_edge(source, woven, mask):
    """Antialias the inside edge using adjacent colors, never the old shirt."""
    src = np.asarray(source)
    out = np.array(woven)
    left, top, right, bottom = mask.getbbox()
    box = np.s_[max(0, top-5):bottom+5, max(0, left-5):right+5]
    inside = np.asarray(mask)[box] > 0
    coverage = cv2.GaussianBlur(inside.astype(np.float32), (9, 9), 1.3)
    border = np.logical_and(inside, coverage < .81)
    exterior = (~inside).astype(np.float32)
    weights = cv2.GaussianBlur(exterior, (9, 9), 1.3)
    neighbors = cv2.GaussianBlur(src[box] * exterior[..., None], (9, 9), 1.3)
    adjacent = neighbors[border] / np.maximum(weights[border, None], 1e-6)
    # At a stair step the convex pixel receives more adjacent color.
    mix = np.clip((.81 - coverage[border]) * 1.65, 0, .45)[:, None]
    patch = out[box]
    patch[border] = np.rint(patch[border] * (1-mix) + adjacent * mix).astype(np.uint8)
    return Image.fromarray(out)
