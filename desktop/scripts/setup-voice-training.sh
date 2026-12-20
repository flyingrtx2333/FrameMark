#!/bin/bash
# One-time macOS setup for local speaker segmentation, transcription and vocal separation.
set -eu
command -v whisper-cli >/dev/null || { echo '请先运行 brew install whisper-cpp' >&2; exit 1; }
command -v uv >/dev/null || { echo '请先运行 brew install uv' >&2; exit 1; }
root="$HOME/.local/share/FrameMark/speech"
mkdir -p "$root"
cd "$root"
test -x venv/bin/python || uv venv --python 3.11 venv
uv pip install --python venv/bin/python 'torch==2.8.0' 'torchaudio==2.8.0' 'demucs==4.1.0' 'sherpa-onnx==2.0.4' scipy soundfile
fetch_model() {
    if ! echo "$2  $1" | shasum -a 256 --check --status 2>/dev/null; then
        curl -fL --retry 3 "$3" -o "$1.part"
        echo "$2  $1.part" | shasum -a 256 --check
        mv "$1.part" "$1"
    fi
}
sherpa=https://github.com/k2-fsa/sherpa-onnx/releases/download
fetch_model campplus.onnx e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25 \
    "$sherpa/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx"
fetch_model segment.tbz 24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488 \
    "$sherpa/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2"
tar -xjf segment.tbz
fetch_model ggml-base.bin 60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe \
    https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin
models="$(venv/bin/python -c 'import torch; print(torch.hub.get_dir())')/checkpoints"
mkdir -p "$models"
fetch_model "$models/955717e8-8726e21a.th" 8726e21a993978c7ba086d3872e7608d7d5bfca646ca4aca459ffda844faa8b4 \
    https://dl.fbaipublicfiles.com/demucs/hybrid_transformer/955717e8-8726e21a.th
