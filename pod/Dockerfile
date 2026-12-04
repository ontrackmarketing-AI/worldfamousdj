# syntax=docker/dockerfile:1.7
# World Famous DJ (WFDJ v2.1) — Lean On-Demand RunPod RTX PRO 6000 Studio Image
# WFDJ-PRD.md §4.4 (3-UID isolation), §8.1 (pinned runtime), §10.6 (/workspace caches, A-21)
#
# Weights, analysis checkpoints, ML caches, and mastering references live on /workspace or R2
# and are NEVER baked into this image.

ARG CUDA_BASE_IMAGE=nvidia/cuda:13.0.2-cudnn-runtime-ubuntu24.04@sha256:14d94b039cb94bbd5da559f303b46bc4b0d5d6c24ab1a9d7b186e566ed3400dc
FROM ${CUDA_BASE_IMAGE} AS mir-builder
ENV PIP_NO_CACHE_DIR=1
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl python3 python3-venv python3-dev build-essential \
    libsndfile1 ffmpeg git && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/wfdj/mir
# NumPy <2 for audio-separator conflicts with vLLM's OpenCV requirement. Keep
# the deconstruction environment separate; GPU model loads still need proof.
RUN /opt/wfdj/mir/bin/pip install --upgrade 'pip<26' wheel 'setuptools==80.9.0' \
    && /opt/wfdj/mir/bin/pip install 'torch==2.8.0+cu128' 'torchaudio==2.8.0+cu128' 'torchvision==0.23.0+cu128' --index-url https://download.pytorch.org/whl/cu128 \
    && /opt/wfdj/mir/bin/pip install 'torch==2.8.0+cu128' 'torchaudio==2.8.0+cu128' 'torchvision==0.23.0+cu128' \
      'setuptools==80.9.0' 'transformers==5.8.0' 'numpy==1.26.4' 'scipy==1.13.1' 'librosa==0.10.2.post1' 'soundfile==0.13.1' 'pandas==2.2.3' \
      'pyannote.core==5.0.0' 'pyannote.database==5.1.0' 'pyannote.metrics==3.2.1' 'pyannote.pipeline==3.0.1' \
      'audio-separator==0.30.2' 'demucs==4.0.1' 'whisperx==3.3.1' 'onnxruntime==1.22.1' \
    && /opt/wfdj/mir/bin/pip check \
    && /opt/wfdj/mir/bin/python -c 'from audio_separator.separator import Separator; from audio_separator.utils.cli import main; from demucs.pretrained import get_model; from whisperx import load_model, load_align_model; import onnxruntime'
FROM ${CUDA_BASE_IMAGE} AS allin1-builder
ENV PIP_NO_CACHE_DIR=1
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl xz-utils git build-essential \
    libssl-dev zlib1g-dev libbz2-dev libreadline-dev libsqlite3-dev libffi-dev liblzma-dev \
    && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL https://www.python.org/ftp/python/3.11.11/Python-3.11.11.tar.xz -o /tmp/python.tar.xz \
    && echo '2a9920c7a0cd236de33644ed980a13cbbc21058bfdc528febb6081575ed73be3  /tmp/python.tar.xz' | sha256sum -c - \
    && tar -xJf /tmp/python.tar.xz -C /tmp \
    && cd /tmp/Python-3.11.11 && ./configure --prefix=/opt/wfdj/python311 --with-ensurepip=install \
    && make -j2 && make install \
    && /opt/wfdj/python311/bin/python3.11 -m venv /opt/wfdj/python311/venv
RUN /opt/wfdj/python311/venv/bin/pip install 'pip<26' setuptools wheel 'numpy==1.23.5' 'scipy==1.13.1' 'Cython==0.29.37' \
    && /opt/wfdj/python311/venv/bin/pip install 'torch==2.0.0+cpu' 'torchaudio==2.0.1+cpu' --index-url https://download.pytorch.org/whl/cpu \
    && curl -fsSL 'https://github.com/SHI-Labs/NATTEN/releases/download/v0.14.6/natten-0.14.6%2Btorch200cpu-cp311-cp311-linux_x86_64.whl' -o '/tmp/natten-0.14.6+torch200cpu-cp311-cp311-linux_x86_64.whl' \
    && echo '07940b22464072505165624df8792979f34947740097e10bc8cbd7ab11c278d7  /tmp/natten-0.14.6+torch200cpu-cp311-cp311-linux_x86_64.whl' | sha256sum -c - \
    && /opt/wfdj/python311/venv/bin/pip install '/tmp/natten-0.14.6+torch200cpu-cp311-cp311-linux_x86_64.whl' \
    && /opt/wfdj/python311/venv/bin/pip install --no-build-isolation 'madmom @ git+https://github.com/CPJKU/madmom.git@27f032e8947204902c675e5e341a3faf5dc86dae' 'numpy==1.23.5' 'scipy==1.13.1' \
    && /opt/wfdj/python311/venv/bin/pip install 'allin1==1.1.0' 'demucs==4.0.1' 'torch==2.0.0+cpu' 'torchaudio==2.0.1+cpu' 'numpy==1.23.5' 'scipy==1.13.1' 'librosa==0.10.2.post1' 'numba==0.60.0' 'huggingface-hub<1' \
    && /opt/wfdj/python311/venv/bin/pip check \
    && /opt/wfdj/python311/venv/bin/python -c 'import allin1, madmom, torch, natten; from natten.functional import natten1dav, natten1dqkrpb, natten2dav, natten2dqkrpb'
FROM ${CUDA_BASE_IMAGE} AS ffmpeg-builder
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl xz-utils build-essential pkg-config nasm \
    libass-dev libx264-dev libfreetype-dev libfontconfig-dev libharfbuzz-dev libsoxr-dev \
    && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL https://ffmpeg.org/releases/ffmpeg-7.1.3.tar.xz -o /tmp/ffmpeg.tar.xz \
    && echo 'f0bf043299db9e3caacb435a712fc541fbb07df613c4b893e8b77e67baf3adbe  /tmp/ffmpeg.tar.xz' | sha256sum -c - \
    && tar -xJf /tmp/ffmpeg.tar.xz -C /tmp \
    && cd /tmp/ffmpeg-7.1.3 \
    && ./configure --prefix=/out --disable-doc --disable-debug --disable-ffplay --enable-gpl --enable-libx264 --enable-libass --enable-libfreetype --enable-libfontconfig --enable-libharfbuzz --enable-libsoxr \
    && make -j2 && make install
FROM ${CUDA_BASE_IMAGE} AS sfizz-builder
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl build-essential cmake pkg-config \
    libsndfile1-dev libx11-dev libfreetype-dev libxcb1-dev libxcb-util-dev libxcb-cursor-dev \
    libxcb-keysyms1-dev libxcb-xkb-dev libxkbcommon-dev libxkbcommon-x11-dev libglib2.0-dev \
    libcairo2-dev libpango1.0-dev libfontconfig1-dev \
    && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL https://github.com/sfztools/sfizz-ui/releases/download/1.2.3/sfizz-1.2.3.tar.gz -o /tmp/sfizz.tar.gz \
    && echo 'ae1a0ea014eae9923b2b8e7b90d35dcebc309301fd82abaf13cbb55f01581c76  /tmp/sfizz.tar.gz' | sha256sum -c - \
    && tar -xzf /tmp/sfizz.tar.gz -C /tmp \
    && cmake -S /tmp/sfizz-1.2.3 -B /tmp/sfizz-build -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=/tmp/sfizz-install -DPLUGIN_LV2=OFF -DPLUGIN_VST3=ON -DSFIZZ_JACK=OFF -DSFIZZ_RENDER=OFF -DENABLE_LTO=OFF \
    && cmake --build /tmp/sfizz-build --parallel 2 \
    && cmake --install /tmp/sfizz-build \
    && bundle="$(find /tmp/sfizz-install -type d -name 'sfizz.vst3' -print -quit)" \
    && test -n "${bundle}" && mkdir -p /out && cp -a "${bundle}" /out/sfizz.vst3 \
    && cp /tmp/sfizz-1.2.3/LICENSE /out/LICENSE
FROM ${CUDA_BASE_IMAGE} AS studio-plugins

ARG VLLM_VERSION=0.26.0
ARG TRANSFORMERS_VERSION=5.8.0
ARG QWEN_MODEL_REVISION=c3a462cc3d38cf351f3b26cbd763469eeb74ef81
ARG DSH_VERSION=0.2.0-rc.2
ARG REAPER_VERSION=7.35
ARG REAPER_SHA256=543d95513654622fbbac3086d63a0495a8db7f12e2ada990c30ad48030e9b8f2
ARG REAPER_EMBED_FOR_DIAGNOSTIC=0
ARG SURGE_XT_VERSION=1.3.4
ARG SURGE_XT_SHA256=a6e55064487f624147d515b9ae5fc79a568b69746675b2083abde628ca7bb151
ARG VITAL_VERSION=1.0.7
ARG LSP_PLUGINS_VERSION=1.2.21
ARG RUNPODCTL_VERSION=1.14.12
ARG RUNPODCTL_SHA256=8ff4ecb476ec7096e5002292e1cf4a76e5f1cd8eac895c0a7576cc366d676135
ARG TAILSCALE_VERSION=1.80.3
ARG TAILSCALE_SHA256=9e93254449842b6051963752241d3ba753d6a9bccdd4f6f204df4ee50926b827
ARG MATCHERING_VERSION=2.0.6
ARG NODE_MAJOR=22
LABEL org.opencontainers.image.title="wfdj-pro6000-qwen-dsh" \
      org.opencontainers.image.description="WFDJ v2.1 3-UID isolated headless bass-music studio"

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    TZ=America/Chicago \
    QWEN_MODEL_REVISION=${QWEN_MODEL_REVISION} \
    HF_HOME=/workspace/hf \
    TORCH_HOME=/workspace/hf/checkpoints/demucs \
    AUDIO_SEPARATOR_MODEL_DIR=/workspace/hf/checkpoints/audio-separator \
    WFDJ_WHISPER_MODEL_PATH=/workspace/hf/checkpoints/whisperx/large-v3-turbo \
    VLLM_CACHE_ROOT=/workspace/cache/vllm \
    TORCHINDUCTOR_CACHE_DIR=/workspace/cache/inductor \
    PIP_NO_CACHE_DIR=1

# ---------------------------------------------------------------------------
# 1. System packages, Xvfb, FFmpeg >= 7, supervisord, audio/VST3 runtime libs
# ---------------------------------------------------------------------------
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      gnupg \
      jq \
      rsync \
      sudo \
      supervisor \
      xvfb \
      xauth \
      libass9 \
      libsoxr0 \
      libx264-164 \
      libharfbuzz0b \
      sox \
      libsndfile1 \
      libasound2t64 \
      libjack-jackd2-0 \
      libgl1 \
      libglib2.0-0 \
      libgtk-3-0t64 \
      libsecret-1-0 \
      libfreetype6 \
      libfontconfig1 \
      libx11-6 \
      libxext6 \
      libxrender1 \
      libxrandr2 \
      libxi6 \
      libxcb1 \
      libxkbcommon0 \
      libxcb-util1 \
      libxcb-cursor0 \
      libxcb-keysyms1 \
      libxcb-xkb1 \
      libxkbcommon-x11-0 \
      libpango-1.0-0 \
      libpangocairo-1.0-0 \
      libsqlite3-0 \
      libreadline8t64 \
      libcurl4t64 \
      python3 \
      python3-venv \
      python3-dev \
      python3-pip \
      git \
      unzip \
      p7zip-full \
      xz-utils \
      tini \
    && rm -rf /var/lib/apt/lists/*


# ---------------------------------------------------------------------------
# 2. Tailscale (userspace-networking + --ssh) & runpodctl (Layer-4 guard)
# ---------------------------------------------------------------------------
RUN curl -fsSL "https://pkgs.tailscale.com/stable/tailscale_${TAILSCALE_VERSION}_amd64.tgz" -o /tmp/tailscale.tgz \
    && echo "${TAILSCALE_SHA256}  /tmp/tailscale.tgz" | sha256sum -c - \
    && tar -xzf /tmp/tailscale.tgz --strip-components=1 -C /usr/local/bin \
         "tailscale_${TAILSCALE_VERSION}_amd64/tailscale" "tailscale_${TAILSCALE_VERSION}_amd64/tailscaled" \
    && ln -s /usr/local/bin/tailscale /usr/bin/tailscale \
    && ln -s /usr/local/bin/tailscaled /usr/sbin/tailscaled \
    && rm /tmp/tailscale.tgz

RUN curl -fsSL "https://github.com/runpod/runpodctl/releases/download/v${RUNPODCTL_VERSION}/runpodctl_${RUNPODCTL_VERSION}_linux_amd64.tar.gz" \
      -o /tmp/runpodctl.tar.gz \
    && echo "${RUNPODCTL_SHA256}  /tmp/runpodctl.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/runpodctl.tar.gz -C /usr/local/bin runpodctl \
    && chmod 0755 /usr/local/bin/runpodctl \
    && rm /tmp/runpodctl.tar.gz

# ---------------------------------------------------------------------------
# 3. Node.js 22 + pinned @deepseek-ai/dsh (secure profile remains unverified)
# ---------------------------------------------------------------------------
RUN curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g "@deepseek-ai/dsh@${DSH_VERSION}" "@deepseek-ai/dsh-mcp-client@${DSH_VERSION}" \
    && test "$(command -v dsh)" = /usr/bin/dsh \
    && test "$(dsh --version)" = "${DSH_VERSION}" \
    && npm cache clean --force

# dsh uses Cordis profile bundles/patches, not a profile.json tool denylist.
# A real locked profile and its native-tool denials must be proven before live
# agent use. No placeholder profile is installed or presented as secure.
COPY pod/assets/dsh-candidate.patch.yml /etc/wfdj/dsh-candidate.patch.yml
COPY pod/assets/dsh-headless /etc/wfdj/dsh-headless
RUN chown -R root:root /etc/wfdj/dsh-headless /etc/wfdj/dsh-candidate.patch.yml \
    && chmod -R a+rX,go-w /etc/wfdj/dsh-headless \
    && chmod 0444 /etc/wfdj/dsh-candidate.patch.yml

# ---------------------------------------------------------------------------
# 4. Headless REAPER 7.x + Bass-Music VST3 Plugin Directories
#    (Surge XT, Vital, sfizz, LSP Plugins, Airwindows; installed read-only)
# ---------------------------------------------------------------------------
COPY pod/tools/install-private-reaper.sh /opt/wfdj/tools/
RUN mkdir -p /opt/REAPER /usr/local/lib/vst3 /opt/studio \
    && if [ "${REAPER_EMBED_FOR_DIAGNOSTIC}" = 1 ]; then \
      REAPER_VER_NODOT="$(echo "${REAPER_VERSION}" | tr -d '.')"; \
      curl -fsSL "https://www.reaper.fm/files/7.x/reaper${REAPER_VER_NODOT}_linux_x86_64.tar.xz" \
        -o /tmp/reaper.tar.xz \
        && bash /opt/wfdj/tools/install-private-reaper.sh /tmp/reaper.tar.xz "${REAPER_SHA256}" \
        && rm -f /tmp/reaper.tar.xz; \
    fi

# Install the official Surge package, including its factory data and dependencies.
# The checksum records the upstream release bytes observed on 2026-12-03.
RUN curl -fsSL "https://github.com/surge-synthesizer/releases-xt/releases/download/${SURGE_XT_VERSION}/surge-xt-linux-x64-${SURGE_XT_VERSION}.deb" -o /tmp/surge.deb \
    && echo "${SURGE_XT_SHA256}  /tmp/surge.deb" | sha256sum -c - \
    && apt-get update && apt-get install -y --no-install-recommends /tmp/surge.deb \
    && surge_bundle='/usr/lib/vst3/Surge XT.vst3' \
    && test -d "${surge_bundle}" \
    && test -n "$(find "${surge_bundle}" -type f -name '*.so' -print -quit)" \
    && cp -a "${surge_bundle}" /usr/local/lib/vst3/ \
    && rm -rf /tmp/surge.deb /var/lib/apt/lists/*

# Install pinned public LSP and Airwindows releases. Archive hashes are observed
# release bytes; preserve their upstream GPL notices when distributing images.
RUN curl -fsSL "https://github.com/lsp-plugins/lsp-plugins/releases/download/${LSP_PLUGINS_VERSION}/lsp-plugins-${LSP_PLUGINS_VERSION}-Linux-x86_64.7z" -o /tmp/lsp.7z \
    && echo "383d039021c5abde58c175ccf0eb3c9b5e41055091f261742507dd78d1dafb77  /tmp/lsp.7z" | sha256sum -c - \
    && 7z x -y -o/tmp/lsp /tmp/lsp.7z >/dev/null \
    && cp -a "/tmp/lsp/lsp-plugins-${LSP_PLUGINS_VERSION}-Linux-x86_64/VST3/lsp-plugins.vst3" /usr/local/lib/vst3/ \
    && mkdir -p /usr/share/doc/wfdj-lsp \
    && cp /tmp/lsp/lsp-plugins-${LSP_PLUGINS_VERSION}-Linux-x86_64/COPYING*.txt /tmp/lsp/lsp-plugins-${LSP_PLUGINS_VERSION}-Linux-x86_64/LICENSE_OFL.txt /usr/share/doc/wfdj-lsp/ \
    && test -s /usr/local/lib/vst3/lsp-plugins.vst3/Contents/x86_64-linux/lsp-plugins.so \
    && rm -rf /tmp/lsp /tmp/lsp.7z
RUN curl -fsSL "https://github.com/baconpaul/airwin2rack/releases/download/DAWPlugin/AirwindowsConsolidated-2026-12-02-51e04a4-Linux.zip" -o /tmp/air.zip \
    && echo "28ac4e9125b2aafdf12f00003bebc2bdd6ce1b7e06bbd3e8405d7dd06079f679  /tmp/air.zip" | sha256sum -c - \
    && unzip -q /tmp/air.zip -d /tmp/air \
    && cp -a '/tmp/air/awcons-products/Airwindows Consolidated.vst3' /usr/local/lib/vst3/AirwindowsConsolidated.vst3 \
    && install -Dm644 /tmp/air/awcons-products/LICENSE.gpl3 /usr/share/doc/wfdj-airwindows/LICENSE.gpl3 \
    && test -s '/usr/local/lib/vst3/AirwindowsConsolidated.vst3/Contents/x86_64-linux/Airwindows Consolidated.so' \
    && rm -rf /tmp/air /tmp/air.zip

COPY --from=sfizz-builder /out/sfizz.vst3 /usr/local/lib/vst3/sfizz.vst3
COPY --from=sfizz-builder /out/LICENSE /usr/share/doc/wfdj-sfizz/LICENSE

# Vital is supplied privately and remains required for qualification.
# Keep /usr/local/lib/vst3 read-only to all non-root users; REAPER scans this path.
RUN mkdir -p \
      /usr/local/lib/vst3/Vital.vst3 \
    && chmod -R 0755 /usr/local/lib/vst3

# Lightweight target for offline REAPER scan/load diagnosis. The default target
# below continues through the complete runtime and image preflight.
COPY pod/tools/probe-reaper-vst3.sh pod/tools/probe-reaper-vst3.lua /opt/wfdj/tools/
FROM studio-plugins AS studio-runtime
COPY --from=ffmpeg-builder /out/bin/ffmpeg /usr/local/bin/ffmpeg
COPY --from=ffmpeg-builder /out/bin/ffprobe /usr/local/bin/ffprobe
COPY --from=ffmpeg-builder /tmp/ffmpeg-7.1.3/COPYING.GPLv2 /usr/share/doc/wfdj-ffmpeg/COPYING.GPLv2
COPY --from=allin1-builder /opt/wfdj/python311 /opt/wfdj/python311
COPY --from=mir-builder /opt/wfdj/mir /opt/wfdj/mir

# ---------------------------------------------------------------------------
# 5. Python venv: vLLM (pinned), matchering, analysis CLIs, wfdj-pod package
#    (Checkpoints/wheels for heavy MIR models live on /workspace/hf, A-21)
# ---------------------------------------------------------------------------
RUN python3 -m venv /opt/wfdj/venv
ENV PATH="/opt/wfdj/venv/bin:${PATH}"

RUN pip install --upgrade pip wheel setuptools \
    && pip install \
      "vllm==${VLLM_VERSION}" \
      "transformers==${TRANSFORMERS_VERSION}" \
      "matchering==${MATCHERING_VERSION}" \
      "librosa>=0.10,<0.12" \
      "soundfile>=0.12,<0.14" \
      "pydantic>=2.7,<3.0" \
      "psycopg[binary]>=3.1,<4.0" \
      "httpx>=0.27,<1.0" \
      "numpy>=1.26,<3.0" \
      "scipy>=1.12,<2.0"

# ---------------------------------------------------------------------------
# 6. 3-UID Privilege Separation (§4.4): wfdjsvc, reaperd, studio
# ---------------------------------------------------------------------------
RUN groupadd -g 10001 wfdjsvc \
    && useradd -m -u 10001 -g 10001 -s /bin/bash wfdjsvc \
    && groupadd -g 10002 reaperd \
    && useradd -m -u 10002 -g 10002 -s /bin/bash reaperd \
    && groupadd -g 10003 studio \
    && useradd -m -u 10003 -g 10003 -s /bin/bash studio \
    && groupadd -g 10004 wfdj-render \
    && usermod -aG wfdj-render wfdjsvc \
    && usermod -aG wfdj-render reaperd \
    && chmod 0700 /home/wfdjsvc /home/reaperd /home/studio \
    && mkdir -p /home/reaperd/.config/REAPER/Scripts /home/reaperd/.config/REAPER/Effects/WFDJ \
    && chown -R reaperd:reaperd /home/reaperd/.config

# Allow wfdjsvc to invoke ONLY exact allowlisted studio tools via sudo with env_reset (§4.4)
RUN cat <<'EOF' > /etc/sudoers.d/wfdj-studio
Defaults:wfdjsvc env_reset
Defaults:wfdjsvc !requiretty
wfdjsvc ALL=(studio) NOPASSWD: \
  /usr/local/bin/wfdj-dsh "", \
  /opt/wfdj/venv/bin/wfdj-audio-qa, \
  /opt/wfdj/venv/bin/wfdj-theory-check, \
  /opt/wfdj/venv/bin/wfdj-keydetect, \
  /opt/wfdj/venv/bin/python -m wfdj_pod.deconstruct *, \
  /opt/wfdj/venv/bin/python -m wfdj_pod.mastering *
wfdjsvc ALL=(reaperd) NOPASSWD: /usr/local/bin/wfdj-master-reaper ""
EOF
RUN chmod 0440 /etc/sudoers.d/wfdj-studio && visudo -cf /etc/sudoers.d/wfdj-studio

# ---------------------------------------------------------------------------
# 7. Copy WFDJ pod code, read-only studio assets, bootstrap & guard scripts
# ---------------------------------------------------------------------------
WORKDIR /opt/wfdj/src
COPY pod/pyproject.toml /opt/wfdj/src/pyproject.toml
COPY pod/wfdj_pod /opt/wfdj/src/wfdj_pod
COPY pod/versions.lock /opt/studio/versions.lock
COPY pod/tools /opt/wfdj/tools

# Avoid asking the image filesystem to rewrite modes that already match.
RUN pip install --no-deps --no-build-isolation /opt/wfdj/src \
    && find /opt/wfdj ! -type l \( ! -perm -0444 -o -perm /0022 \
         -o \( \( -type d -o -perm /0111 \) ! -perm -0111 \) \) \
         -exec chmod a+rX,go-w {} +

# Read-only assets synced atomically to /workspace/studio at boot (entrypoint step 4)
COPY pod/templates /opt/studio/templates
COPY pod/samples /opt/studio/samples
COPY pod/lua /opt/studio/lua
COPY pod/jsfx /opt/studio/jsfx
COPY pod/vendor/reaper-mcp /opt/studio/vendor/reaper-mcp
COPY docs/agent-manual /opt/studio/manuals
RUN chmod -R a+rX,go-w /opt/studio

COPY pod/entrypoint.sh /usr/local/bin/wfdj-entrypoint.sh
COPY pod/supervisord.conf /etc/supervisor/conf.d/wfdj-supervisord.conf
COPY pod/tools/wfdj-pod-guard.sh /usr/local/sbin/wfdj-pod-guard.sh
COPY pod/tools/wfdj-dsh /usr/local/bin/wfdj-dsh
COPY pod/tools/wfdj-master-reaper.sh /usr/local/bin/wfdj-master-reaper
RUN chown root:root /usr/local/bin/wfdj-dsh /usr/local/bin/wfdj-master-reaper \
    && chmod 0755 /usr/local/bin/wfdj-dsh /usr/local/bin/wfdj-master-reaper /usr/local/bin/wfdj-entrypoint.sh /usr/local/sbin/wfdj-pod-guard.sh \
    && chmod 0644 /etc/supervisor/conf.d/wfdj-supervisord.conf

# No exposed TCP ports: Tailscale userspace SSH only; vLLM binds 127.0.0.1:8000
# Bind provenance after package and runtime layers so release SHA changes can reuse them.
ARG GIT_SHA=dev
LABEL org.opencontainers.image.revision="${GIT_SHA}"
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/wfdj-entrypoint.sh"]
