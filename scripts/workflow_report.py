"""Validate original workflow results and render a local, linkable gallery."""
from pathlib import Path
from html import escape
import csv
import hashlib
import json
import math
from PIL import Image, ImageChops, ImageOps, ImageStat

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / 'workspace/diagnostics/workflows'
LABELS = {
    "klein":"FLUX.2 Klein 4B", "chroma":"Chroma1 HD",
    "sd35":"SD 3.5 Medium · BF16", "realvis":"RealVis XL · 4 kênh",
    "depth":"Qwen Image · Depth", "florence":"Florence-2 + SAM 2 · Mặt nạ",
    "inpaint":"Qwen Image · Xóa bình hoa", "outpaint":"Qwen Image · Mở rộng khung",
    "anatomy":"Qwen Image · Bàn tay phải", "enhance":"RealESRGAN · Phóng lớn 2×",
    "face":"LivePortrait · Biểu cảm", "regenerate":"LivePortrait · Tạo lại",
    "makeup":"Trang điểm · Màu", "compare":"So sánh trang điểm",
    "catvton":"CatVTON · Một ảnh", "batch":"CatVTON · Hai ảnh",
    "idm":"IDM-VTON · Studio", "idm-reference":"IDM-VTON · Độc lập"
}


def validate(folder, record):
    checked = []
    for filename in record.get("files") or ["result.png"]:
        file = folder / filename
        if not file.resolve().is_relative_to(folder.resolve()):
            raise ValueError(filename)
        with Image.open(file) as image:
            image.load()
            if image.format != "PNG" or max(ImageStat.Stat(image.convert("RGB")).stddev) < 1:
                raise ValueError("Ảnh rỗng hoặc sai định dạng.")
            if not checked and list(image.size) != record["size"]:
                raise ValueError("Sai kích thước.")
            checked.append(dict(file=filename, size=list(image.size),
                                sha256=hashlib.sha256(file.read_bytes()).hexdigest()))
    if not math.isfinite(record["seconds"]) or record["seconds"] <= 0:
        raise ValueError("Thời gian không hợp lệ.")
    return checked


def vase_edge_metrics(output):
    """Fixed, repeatable regions on the 3864 x 5152 real-vase fixture only."""
    import cv2
    import numpy as np
    img = np.asarray(output)
    def region(start,end):
        x = np.arange(start,end)
        y = np.rint(4638-.07158*x).astype(int)
        band = img[y+np.arange(-28,50)[:,None],x].mean(2).astype('float32')
        sm = cv2.blur(band,(5,3))
        contrast = sm[4:]-sm[:-4]
        return dict(edgeContrast=round(float(np.median(contrast[:44].max(0))),2),
                    weaveContrast=round(float(np.abs(np.diff(band[42:58],axis=1)).mean()),2),
                    darkColumns=int(((-contrast[6:36]).max(0)>15).sum()))
    left,center,right = region(1000,1260),region(1400,2600),region(2780,3040)
    def light(lo,hi):
        x = np.arange(lo,hi)
        y = np.rint(4638-.07158*x).astype(int)+np.arange(40,100)[:,None]
        return float(img[y,x].mean())
    shadow = abs(light(1750,2450)-(light(500,1150)+light(3050,3700))/2)
    bright = int((img[4350:4460,1450:2500].mean(2)>95).sum())
    flags = []
    for key in ('edgeContrast','weaveContrast'):
        if not .8*min(left[key],right[key]) <= center[key] <= 1.2*max(left[key],right[key]):
            flags.append(key)
    if center['darkColumns']>12 or bright>10 or shadow>10:
        flags.append('lighting')
    return dict(left=left,center=center,right=right,shadowDelta=round(shadow,2),
                brightPixels=bright,review=flags)


def preservation(folder, row):
    with Image.open(ROOT / 'samples' / row['sample']) as source:
        original = ImageOps.exif_transpose(source).convert('RGB')
    with Image.open(folder / 'result.png') as result:
        output = result.convert('RGB')
    if row['case']=='inpaint' and row['sample']=='demo/objects/real-vase.jpg' and output.size==(3864,5152):
        row['edgeQuality']=vase_edge_metrics(output)
    if row['case'] == 'outpaint':
        if output.size != (original.width + 128, original.height):
            raise ValueError('Sai kích thước mở rộng.')
        output = output.crop((64, 0, original.width + 64, original.height))
        protected = Image.new('L', original.size, 255)
    else:
        runs = folder.parent / '_runs/outputs'
        pattern = f"inpaint_{Path(row['sample']).stem}_*/result_seed_{row['seed']}.png"
        for path in sorted(runs.glob(pattern), reverse=True):
            with Image.open(path) as saved:
                if saved.size != output.size or ImageChops.difference(saved.convert('RGB'), output).getbbox():
                    continue
            with Image.open(path.with_name('editable_mask.png')) as mask:
                protected = mask.convert('L').point([255] + [0] * 255)
            break
        else:
            raise ValueError('Không tìm thấy mặt nạ khớp với ảnh đầu ra.')
    if original.size != output.size or protected.size != original.size:
        raise ValueError('Kích thước ảnh và mặt nạ không khớp.')
    r, g, b = ImageChops.difference(original, output).split()
    changed = ImageChops.lighter(ImageChops.lighter(r, g), b).point([0] + [255] * 255)
    return dict(protectedPixels=protected.histogram()[255],
                changedProtected=ImageChops.multiply(changed, protected).histogram()[255],
                changedTotal=changed.histogram()[255])


def geometry_gallery(root):
    rows = json.loads((root/'summary.json').read_text(encoding='utf8'))
    cards = []
    for row in rows:
        folder = root / row['folder']
        if not folder.resolve().is_relative_to(root.resolve()):
            raise ValueError(folder)
        if not row['ok']:
            cards.append('<article>'+escape(row.get('error','Lỗi tạo ảnh'))+'</article>')
            continue
        record = validate(folder,row)[0]
        review = folder/'review.json'
        label = 'Chưa đánh giá'
        if review.exists():
            note = json.loads(review.read_text(encoding='utf-8-sig'))
            if record['sha256'] == note['sha256']:
                label = note['category']+' · '+note['note']
        url = escape(row['folder'])+'/result.png'
        guard = row.get('geometry') or {}
        attempts = guard.get('attempts',[])
        chosen = guard.get('selectedSeed',row['seed'])
        history = ''
        for n,attempt in enumerate(attempts,1):
            title = f"Seed {attempt['seed']}"
            trial = folder/f'attempt-{n}.png'
            if trial.is_file():
                title = f'<a style="color:#ffca74" href="{escape(folder.name)}/{trial.name}">{title}</a>'
            reason = escape(', '.join(attempt['issues']) or 'không phát hiện lỗi')
            history += f"<li>{title} · {reason}<br>{escape(attempt['prompt'])}"
            if attempt.get('negativePrompt'):
                history += '<br>Điều cần tránh · '+escape(attempt['negativePrompt'])
            history += '</li>'
        previous = 'sd35-guard' if root.name=='sd35-angle' else 'sd35-geometry'
        initial = root.parent/previous/row['folder']/'result.png'
        baseline = ''
        if initial.is_file() and root.name!=previous:
            baseline = f'<a href="../{previous}/{url}" style="color:#ffca74">Xem ảnh trước nâng cấp</a>'
        cards.append(f"""<article><a href="{url}"><img src="{url}" alt="{escape(row['folder'])}"></a>
        <h2>Seed {row['seed']} → {chosen} · {row['seconds']:.2f} s</h2><p>{escape(label)}</p>
        {baseline}<details><summary>Mô tả và kết quả tự động · {len(attempts) or 1} lượt</summary>
        <ol>{history}</ol>{'' if history else escape(row['prompt'])}</details></article>""")
    page = """<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Kiểm tra hình học SD 3.5</title><style>body{background:#101623;color:#eef3fc;margin:4vw;font:16px/1.5 system-ui}
    main{display:grid;grid-template-columns:repeat(3,1fr);gap:18px}article{background:#1b2638;padding:16px;border-radius:16px}
    img{width:100%;border-radius:8px}summary{cursor:pointer;color:#ffca74}h2{font-size:18px}@media(max-width:720px){main{display:block}article{margin:1em 0}}</style>
    <h1>SD 3.5 Medium · 4 mô tả × 3 seed</h1>
    <p>512 × 512 · 28 bước · SLG bật. Lượt đầu gồm nạp model. Mở ảnh để xem tệp PNG gốc.</p>
    <p>Kiểm tra trực quan số lượng và kết nối của các bộ phận chính, mức độ khớp mô tả và phần bị cắt khỏi khung.</p><main>"""
    (root/'index.html').write_text(page+''.join(cards)+'</main></html>',encoding='utf8')


def comparison(dest, rows, baseline):
    previous = {row['case']:row for row in json.loads(Path(baseline).read_text(encoding='utf-8-sig'))['rows']}
    headings = ['Workflow', 'Bước', 'Giây', 'RAM tiến trình (GiB)', 'VRAM (MiB)', 'PNG trùng SHA-256']
    body = []
    with (dest/'comparison.csv').open('w', newline='', encoding='utf-8-sig') as file:
        writer = csv.writer(file)
        writer.writerow(['Workflow'] + [f'{name} {phase}' for name in headings[1:-1]
                                       for phase in ('trước','sau')] + [headings[-1]])
        for row in rows:
            key = row['case']
            old = previous.get(key, {})
            cells = []
            for field in ('steps','seconds','processPeakWorkingSetBytes','peakMiB'):
                pair = []
                for item in (old,row):
                    value = item.get(field)
                    if field == 'peakMiB' and key == 'florence':
                        value = None
                    if value is not None and field == 'processPeakWorkingSetBytes':
                        value = round(value/2**30,2)
                    pair.append('—' if value is None else str(value))
                cells.append(pair)
            hashes = [[f['sha256'] for f in item.get('verified',[])] for item in (old,row)]
            same = ('Có' if hashes[0]==hashes[1] else 'Không') if all(hashes) else '—'
            title = LABELS[key]
            writer.writerow([title]+[v for pair in cells for v in pair]+[same])
            values = [title]+[' → '.join(pair) for pair in cells]+[same]
            body.append('<tr>'+''.join(f'<td>{escape(v)}</td>' for v in values)+'</tr>')
    return ('<h2>So sánh trước → sau</h2><a href="comparison.csv">Mở bảng CSV</a>'
            '<p>Đỉnh RAM tính cho cả tiến trình đến khi kết thúc mỗi tác vụ. Các lượt dùng chung pipeline có thể tận dụng model đã nạp. Không cộng các đỉnh RAM. Florence chạy thêm tiến trình con nên không so sánh VRAM.</p>'
            '<section style="overflow:auto"><table style="white-space:nowrap;border-spacing:18px 6px;text-align:left"><tr>'
            + ''.join(f'<th>{h}</th>' for h in headings) + '</tr>' + ''.join(body) + '</table></section>')


def build(dest=DEST, baseline=None):
    rows, cards = [], []
    for key, title in LABELS.items():
        folder = dest / key
        report = folder / 'report.json'
        if key == 'idm-reference' or not report.exists():
            continue
        row = json.loads(report.read_text(encoding="utf-8-sig"))
        if row['case'] != key:
            raise ValueError(key)
        rows.append(row)
        if not row.get('ok'):
            cards.append(f"<article><h2>{title}</h2><p>{escape(row.get('error',''))}</p></article>")
            continue
        checked = row["verified"] = validate(folder, row)
        review_path = folder / 'review.json'
        if review_path.exists():
            review = json.loads(review_path.read_text(encoding='utf8'))
            if review['sha256'] == checked[0]['sha256']:
                row['visualReview'] = review
        rowscope = "Đối chứng độc lập" if row.get("scope") else "Luồng ứng dụng"
        stats = [f"{row['seconds']:.2f} giây", " × ".join(map(str,row['size']))]
        if 'visualReview' in row:
            stats.append(escape(row['visualReview']['note']))
        if key in ('anatomy', 'inpaint', 'outpaint'):
            metric = row['preservation'] = preservation(folder, row)
            if row.get('edgeQuality'):
                quality = row['edgeQuality']
                stats.append(f"Độ tương phản mép {quality['center']['edgeContrast']} · sợi vải {quality['center']['weaveContrast']}")
                if quality['review']:
                    stats.append("Cần kiểm tra lại phần nối")
            stats.append(f"{metric['changedProtected']:,}/{metric['protectedPixels']:,} pixel cần giữ đã thay đổi")
        if row.get('steps'):
            stats.append(f"{row['steps']} bước")
        if row.get('skipLayerGuidance'):
            stats.append("Bật hỗ trợ hình học SLG")
        if row.get('geometry'):
            guard = row['geometry']
            stats.append(f"Seed {guard['selectedSeed']} · {len(guard['attempts'])} lượt")
            if guard['needsReview']:
                stats.append("Cần kiểm tra hình học")
        if row['peakMiB'] and key != 'florence':
            stats.append(f"{row['peakMiB']:,.0f} MiB VRAM")
        if row.get('processPeakWorkingSetBytes'):
            stats.append(f"Đỉnh RAM cả tiến trình {row['processPeakWorkingSetBytes']/2**30:.1f} GiB")
        images = ''.join(f'<a href="{key}/{escape(item["file"])}"><img loading="lazy" alt="{title}" src="{key}/{escape(item["file"])}"></a>' for item in checked)
        cards.append(f'<article><small>{rowscope}</small><h2>{title}</h2><div>{images}</div><p>{" · ".join(stats)}</p><a href="{key}/report.json">Chi tiết</a></article>')
    good = sum(bool(r.get('ok')) for r in rows)
    count = sum(len(r.get('verified',[])) for r in rows)
    output = dict(success=good, attempts=len(rows), png=count,
                  visualFailures=[r['case'] for r in rows if r.get('visualReview', {}).get('passed') is False],
                  rows=rows)
    (dest/'summary.json').write_text(json.dumps(output,ensure_ascii=False,indent=2),encoding='utf8')
    page = """<!doctype html><html lang="vi"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>AI Atelier • Kết quả chạy thực tế</title>
    <style>body{font:16px/1.5 system-ui;margin:4vw;background:#0d121b;color:#eef3fc}main{display:grid;gap:18px;grid-template-columns:repeat(auto-fit,minmax(min(360px,100%),1fr))}
    h1{font-size:clamp(26px,4vw,46px);margin:.2em 0}h2{font-size:20px;margin:.4em 0 .7em}small,a{color:#ffca74}p{color:#c5d2e1;max-width:95ch}
    article{background:#161f2c;border:1px solid #374861;border-radius:16px;padding:18px}div{display:flex;gap:6px}div a{flex:1;min-width:0}img{display:block;background:#0d121b;width:100%;height:280px;object-fit:contain;border-radius:8px}</style>
    <small>AI ATELIER 3.3.0 • NVIDIA RTX A4500 Laptop</small><h1>Ảnh đầu ra theo tác vụ</h1>"""
    page += f"<p>{good} lượt xuất kết quả trong {len(rows)} lượt thử · {count} tệp PNG đã đọc lại. Chọn ảnh để xem bản gốc.</p>"
    page += """<p>Mỗi tác vụ đo một lượt, gồm nạp model nếu chưa có trong bộ nhớ. Một số lượt chạy đồng thời hoặc dùng chung pipeline. Số MiB là đỉnh cấp phát của PyTorch trong tiến trình chính. Các phép đo không phải xếp hạng chất lượng hay tốc độ độc lập.</p>
    <p>Ảnh ấm trà dùng chung mô tả và seed 4242. Ba tác vụ chỉnh vùng Qwen chạy ở cấu hình xem trước 6 bước. Mặt nạ Florence được dùng để xóa bình hoa. Lô trang phục giữ cả kết quả dưới ngưỡng để kiểm tra trực quan. Tạo lại khuôn mặt bao gồm lần tạo ban đầu.</p>
    <p>Studio hỗ trợ CLIP cho RealVis XL, SD 3.5 Medium và IDM-VTON. Các tuyến ControlNet SDXL và SD3.5 đã ngừng hỗ trợ trong Studio.</p><main>"""
    if baseline:
        page = page.replace('<main>', comparison(dest,rows,baseline)+'<main>')
    (dest/'index.html').write_text(page+''.join(cards)+'</main></html>',encoding='utf8')
    print(good,len(rows),count)
    return output


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('--baseline', type=Path)
    build(baseline=parser.parse_args().baseline)

