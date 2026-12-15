"""Read bounded, locally staged article images. No model downloads or network services."""
import json
import os
import sys
from pathlib import Path

import cv2
import numpy as np


def engine():
    if sys.argv[2] == 'paddle':
        # Windows CUDA 13 wheels put the DLLs outside Paddle's search path.
        nv = Path(sys.prefix) / 'Lib' / 'site-packages' / 'nvidia'
        for directory in (nv / 'cu13/bin/x86_64', nv / 'cudnn/bin'):
            if directory.is_dir():
                os.environ['PATH'] = str(directory) + os.pathsep + os.environ['PATH']
        import paddle
        from paddleocr import PaddleOCR
        gpu = paddle.device.is_compiled_with_cuda() and paddle.device.cuda.device_count() > 0
        reader = PaddleOCR(device='gpu:0' if gpu else 'cpu', enable_mkldnn=False, cpu_threads=4,
                           use_doc_orientation_classify=False, use_doc_unwarping=False)
        def recognize(image):
            page = next(iter(reader.predict(image)))
            return zip(page['rec_polys'], page['rec_texts'], page['rec_scores'])
    else:
        try:
            from rapidocr_onnxruntime import RapidOCR
        except ImportError:
            from rapidocr import RapidOCR
        reader = RapidOCR()
        def recognize(image):
            result = reader(image)
            if isinstance(result, tuple):
                return result[0] or []
            return zip(result.boxes, result.txts, result.scores) if result.txts else []
    return recognize


def scan(path, recognize):
    image = cv2.imdecode(np.fromfile(path, dtype=np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        return None
    height, width = image.shape[:2]
    lines = []
    for poly, text, score in recognize(image):
        points = np.asarray(poly).reshape(-1, 2)
        x, y = points.min(axis=0)
        right, bottom = points.max(axis=0)
        # A bottom-to-top axis often yields just the last few letters.
        if bottom - y > 3 * (right - x) > 0:
            pad = 6
            crop = image[max(0, int(y)-pad):int(bottom)+pad, max(0, int(x)-pad):int(right)+pad]
            rotated = cv2.rotate(crop, cv2.ROTATE_90_CLOCKWISE)
            candidates = list(recognize(cv2.copyMakeBorder(rotated, 18, 18, 18, 18, cv2.BORDER_REPLICATE)))
            if candidates:
                _, better, confidence = max(candidates, key=lambda row: len(row[1]) * row[2])
                if confidence >= 0.75 and len(better) >= len(text):
                    text, score = better, confidence
        if score < 0.62 or not text.strip():
            continue
        lines.append(dict(text=text.strip()[:800], x=int(x), y=int(y),
                          w=int(right-x), h=int(bottom-y)))
    return dict(width=width, height=height, lines=lines[:200])


if __name__ == '__main__':
    folder = Path(sys.argv[1])
    read = engine()
    for file in sorted(folder.glob('*.img')):
        try:
            result = scan(file, read)
        except Exception:
            result = None
        file.with_suffix('.json').write_text(json.dumps(result, ensure_ascii=False), encoding='utf-8')
