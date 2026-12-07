"""AllNoted: transcribe one audio file with faster-whisper on the NVIDIA GPU (falls back to the CPU).

Usage: python transcribe.py <audio> --lang pt --model large-v3-turbo --models-dir <dir> [--prompt "terms"]
Prints progress lines "P <0..1>" on stderr and the result as JSON on stdout: [{"t": seconds, "text": "..."}].
"""
import argparse
import glob
import json
import os
import sys


def add_cuda_dlls():
    # cuBLAS / cuDNN come from the nvidia-* pip packages inside this venv.
    base = os.path.join(sys.prefix, "Lib", "site-packages", "nvidia")
    for d in glob.glob(os.path.join(base, "*", "bin")):
        os.add_dll_directory(d)
        os.environ["PATH"] = d + os.pathsep + os.environ.get("PATH", "")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("audio")
    ap.add_argument("--lang", default="pt")
    ap.add_argument("--model", default="large-v3-turbo")
    ap.add_argument("--models-dir", default=None)
    ap.add_argument("--prompt", default="")
    a = ap.parse_args()

    add_cuda_dlls()
    from faster_whisper import WhisperModel

    try:
        model = WhisperModel(a.model, device="cuda", compute_type="float16", download_root=a.models_dir)
        device = "cuda"
    except Exception as e:  # no usable GPU: slower, same result
        print(f"GPU unavailable ({e}); using CPU", file=sys.stderr, flush=True)
        model = WhisperModel(a.model, device="cpu", compute_type="int8", download_root=a.models_dir)
        device = "cpu"
    print(f"DEVICE {device}", file=sys.stderr, flush=True)

    # Mixed Portuguese/English: transcribe in the meeting language, and say in the prompt that English terms
    # appear and must be written as said (Whisper then keeps them instead of translating or mangling them).
    # The prompt must read like real speech: Whisper copies its style (and can copy instructions into the text).
    hint = {
        "pt": "Português de Portugal. Estou a falar contigo. Ela não está a atender. Espera aí, deixa-me tentar ligar outra vez. O telemóvel está ao pé do computador. Falamos na reunião e depois dás-me feedback.",
        "en": "Hi. So, about the deadline for the layout, let's discuss it in the meeting.",
    }.get(a.lang, "")
    vocab = ", ".join(w.strip() for w in a.prompt.replace("\n", ",").split(",") if w.strip())
    prompt = (hint + (" " + vocab + "." if vocab else "")).strip() or None

    # Decode with ffmpeg (already used by the server) to 16 kHz mono float32.
    import subprocess
    import numpy as np

    ffmpeg = os.environ.get("FFMPEG_PATH", "ffmpeg")
    pcm = subprocess.run(
        [ffmpeg, "-hide_banner", "-loglevel", "error", "-i", a.audio, "-f", "f32le", "-ac", "1", "-ar", "16000", "pipe:1"],
        check=True,
        capture_output=True,
    ).stdout
    audio = np.frombuffer(pcm[: len(pcm) - len(pcm) % 4], dtype=np.float32)

    segments, info = model.transcribe(
        audio,
        language=a.lang if a.lang in ("pt", "en") else None,
        initial_prompt=prompt,
        vad_filter=True,  # skip silence: no invented sentences in quiet parts
        vad_parameters={"min_silence_duration_ms": 700},
        condition_on_previous_text=False,  # stops the "same sentence over and over" loops
        beam_size=5,
        temperature=[0.0, 0.2, 0.4, 0.6],
        no_speech_threshold=0.6,
    )
    total = info.duration or 1
    out = []
    for s in segments:
        text = s.text.strip()
        if text:
            out.append({"t": round(s.start), "text": text})
        print(f"P {min(1.0, s.end / total):.3f}", file=sys.stderr, flush=True)
    json.dump(out, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
