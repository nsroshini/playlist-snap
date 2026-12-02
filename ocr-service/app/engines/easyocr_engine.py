"""
EasyOCR implementation of BaseOCREngine. This is the only file in the
service that imports easyocr directly - if EasyOCR is ever replaced,
this is the only file that needs to be deleted/rewritten.
"""
import os
import threading
from contextlib import nullcontext

# Cap native thread pools BEFORE importing torch/easyocr. Unbounded
# OpenMP threads plus even a single inference can oversubscribe a
# laptop CPU and make sequential uploads look like timeouts.
_threads = os.getenv("OCR_TORCH_THREADS", "4")
os.environ.setdefault("OMP_NUM_THREADS", _threads)
os.environ.setdefault("MKL_NUM_THREADS", _threads)

import io
import numpy as np
from PIL import Image
import easyocr

from app.engines.base_engine import BaseOCREngine, OCRLine
from app.config import settings

_reader = None
_device = "not loaded"
_reader_lock = threading.Lock()
_inference_lock = threading.Lock()


def is_reader_ready() -> bool:
    return _reader is not None


def reader_device() -> str:
    return _device


def _get_reader():
    """
    Builds the EasyOCR reader once per process. Loading the model is
    the expensive part, so it's kept warm across requests instead of
    being rebuilt every call - while the image itself is never cached
    or written to disk.
    """
    global _reader, _device
    if _reader is not None:
        return _reader

    with _reader_lock:
        if _reader is None:
            try:
                import torch
                torch.set_num_threads(max(1, int(_threads)))
            except (ImportError, ValueError, TypeError):
                pass
            print(
                f"[ocr] initializing EasyOCR reader "
                f"(languages={settings.ocr_languages_list}, gpu={settings.ocr_gpu})"
            )
            use_gpu = settings.ocr_gpu
            if use_gpu:
                try:
                    import torch
                    if torch.cuda.is_available():
                        # is_available() doesn't create a CUDA context.
                        # Creating one can still fail (on Windows it needs
                        # spare system RAM / page file), and then EasyOCR
                        # would crash the whole process. Probe first.
                        try:
                            torch.zeros(1, device="cuda")
                            _device = f"cuda ({torch.cuda.get_device_name(0)})"
                        except Exception as exc:  # noqa: BLE001
                            print(
                                f"[ocr] WARNING: GPU found but CUDA could not start ({exc}). "
                                "Usually not enough free system memory. Falling back to CPU."
                            )
                            use_gpu = False
                    else:
                        # Don't fail silently: say loudly that we fell back.
                        print(
                            "[ocr] WARNING: OCR_GPU=true but PyTorch has no CUDA support "
                            f"(torch {torch.__version__}). Falling back to CPU."
                        )
                        use_gpu = False
                except ImportError:
                    use_gpu = False
            if not use_gpu:
                _device = "cpu"
            _reader = easyocr.Reader(settings.ocr_languages_list, gpu=use_gpu)
            print(f"[ocr] EasyOCR reader ready on {_device}")
    return _reader


class EasyOCREngine(BaseOCREngine):
    def warmup(self) -> None:
        _get_reader()

    def is_ready(self) -> bool:
        return is_reader_ready()

    def device(self) -> str:
        return reader_device()

    def read_lines(self, image_bytes: bytes, timer=None) -> list[OCRLine]:
        stage = timer.stage if timer is not None else lambda *_args, **_kwargs: nullcontext()

        # EasyOCR / PyTorch inference is not safe to run in parallel in
        # this process. The asyncio queue in routes.py prevents extra
        # threadpool work; this lock is the last line of defence if
        # two threads still reach the model.
        with _inference_lock:
            with stage("imageDecode"):
                image = Image.open(io.BytesIO(image_bytes)).convert("RGB")
                np_image = np.array(image)

            if timer is not None:
                # Attach dimensions to the decode stage without logging pixels.
                for i in range(len(timer.marks) - 1, -1, -1):
                    name, ms, _extra = timer.marks[i]
                    if name == "imageDecode":
                        timer.marks[i] = (name, ms, f"{image.width}x{image.height}")
                        break

            with stage("readerInit"):
                reader = _get_reader()

            with stage("easyocrInference"):
                # detail=1 returns (bbox, text, confidence) tuples. bbox is a
                # 4-point polygon [[x,y], [x,y], [x,y], [x,y]] going clockwise
                # from top-left.
                results = reader.readtext(np_image, detail=1, paragraph=False)

            with stage("ocrPostprocess"):
                lines = []
                for bbox, text, confidence in results:
                    cleaned = text.strip()
                    if cleaned:
                        xs = [point[0] for point in bbox]
                        ys = [point[1] for point in bbox]
                        lines.append(OCRLine(
                            text=cleaned,
                            confidence=float(confidence),
                            left=float(min(xs)),
                            top=float(min(ys)),
                            right=float(max(xs)),
                            height=float(max(ys) - min(ys)),
                        ))

                # EasyOCR does NOT guarantee its output is in top-to-bottom,
                # left-to-right reading order - that order reflects internal
                # detection/grouping, and it has no notion of separate UI
                # columns. A Spotify list row lays out title+artist stacked on
                # the left while album name / date added / duration sit well
                # to the right at a similar height, so without an explicit
                # sort those column values can land between a title and its
                # real artist line purely by chance.
                #
                # Bucket by a coarse row-band on `top` (so vertically-jittery
                # text belonging to the same visual line still groups
                # together) and order left-to-right within each band. This
                # restores the top-to-bottom reading order read_lines()'s
                # contract promises, which parser.py's title/artist pairing
                # depends on.
                ROW_BAND_PX = 12
                lines.sort(key=lambda line: (round(line.top / ROW_BAND_PX), line.left))
                return lines
