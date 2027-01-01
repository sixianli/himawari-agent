FROM mcr.microsoft.com/playwright:v1.62.1-noble@sha256:dcc5531e97840b9b5e794f2814476b21571c5124a3fca2267d73041f56e7580e AS computer

ARG MICROMAMBA_VERSION=2.3.3-0
ARG MICROMAMBA_SHA256_ARM64=0289350c2c89f7410554041e25b444cce30df326b227e70ead3e4a1e0b316286
ARG MICROMAMBA_SHA256_AMD64=9496f94a8b78c536573c93d946ec9bba74bd9ff79ee55aaa4b546e30db8f511b

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      7zip bzip2 ca-certificates curl fd-find file fontconfig fonts-lxgw-wenkai fonts-noto-cjk git jq \
      less libharfbuzz-subset0 libpango-1.0-0 libpangoft2-1.0-0 nano pandoc procps python3 \
      python3-pdfminer python3-pip python3-venv ripgrep unzip wget xz-utils zip \
 && rm -rf /var/lib/apt/lists/*

RUN pip3 install --no-cache-dir --break-system-packages \
      matplotlib==3.9.3 msoffcrypto-tool==6.1.2 openpyxl==3.1.5 pandas==2.2.3 pi-heif==1.4.0 pillow==13.0.0 \
      pypdf==5.1.0 python-docx==1.1.2 python-pptx==1.0.2 reportlab==4.2.5

COPY document-python-requirements.txt /tmp/document-python-requirements.txt
RUN python3 -m venv /usr/lib/himawari-document-python \
 && /usr/lib/himawari-document-python/bin/python -I -m pip install --no-cache-dir \
      --disable-pip-version-check --require-hashes --only-binary=:all: --no-deps \
      -r /tmp/document-python-requirements.txt \
 && rm /tmp/document-python-requirements.txt \
 && fc-cache -f >/dev/null

RUN arch="$(dpkg --print-architecture)" \
 && case "$arch" in \
      arm64) asset=linux-aarch64; sum="$MICROMAMBA_SHA256_ARM64" ;; \
      amd64) asset=linux-64; sum="$MICROMAMBA_SHA256_AMD64" ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac \
 && curl -fsSL -o /usr/local/bin/micromamba \
      "https://github.com/mamba-org/micromamba-releases/releases/download/${MICROMAMBA_VERSION}/micromamba-${asset}" \
 && echo "$sum  /usr/local/bin/micromamba" | sha256sum -c - \
 && chmod 0755 /usr/local/bin/micromamba

RUN mkdir -p /opt/himawari-browser \
 && cd /opt/himawari-browser \
 && npm init -y >/dev/null \
 && npm install --omit=dev --no-audit --no-fund --save-exact playwright-core@1.62.1 \
 && chrome="$(find /ms-playwright -path '*chromium-*' -type f -name chrome -perm -u+x | head -n 1)" \
 && test -n "$chrome" \
 && ln -s "$chrome" /usr/local/bin/himawari-chromium \
 && rm -rf /ms-playwright/firefox-* /ms-playwright/webkit-*

COPY himawari-browser.mjs browser-hand.mjs browser-inbox.mjs browser-move.mjs browser-one-send.mjs browser-page-scripts.mjs browser-payment.mjs browser-picture.mjs browser-place.mjs browser-playwright.mjs browser-proxy.mjs browser-shape.mjs browser-sight.mjs browser-sign-in.mjs /opt/himawari-browser/
COPY himawari-browser /usr/local/bin/himawari-browser
RUN chmod 0755 /usr/local/bin/himawari-browser

ENV HOME=/home/himawari \
    HIMAWARI_BROWSER_EXECUTABLE=/usr/local/bin/himawari-chromium \
    MAMBA_ROOT_PREFIX=/home/himawari/.micromamba \
    PIP_USER=1 \
    PIP_BREAK_SYSTEM_PACKAGES=1 \
    NPM_CONFIG_PREFIX=/home/himawari/.local \
    PATH=/home/himawari/.local/bin:/home/himawari/.micromamba/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    HIMAWARI_COMMAND_PATH=/home/himawari/.local/bin:/home/himawari/.micromamba/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

WORKDIR /home/himawari

FROM computer AS project

ARG GH_VERSION=2.108.0
ARG GH_SHA256_ARM64=dc79baf37de1cd59e48ea51176ab2e2f86822da14fc1f7aec7a9c5f6792843ac
ARG GH_SHA256_AMD64=76a64c047e63e296c7dc193ec56918dd852b6da8f1dbeeab5e60eb1faed01b7f

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      build-essential libnss3-tools openssh-client pkg-config python3-dev rsync sqlite3 tini \
 && rm -rf /var/lib/apt/lists/*

RUN arch="$(dpkg --print-architecture)" \
 && case "$arch" in \
      arm64) sum="$GH_SHA256_ARM64" ;; \
      amd64) sum="$GH_SHA256_AMD64" ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac \
 && curl -fsSL -o /tmp/gh.deb "https://cli.github.com/packages/pool/main/g/gh/gh_${GH_VERSION}_${arch}.deb" \
 && echo "$sum  /tmp/gh.deb" | sha256sum -c - \
 && dpkg -i /tmp/gh.deb \
 && rm /tmp/gh.deb

COPY project-tools/package.json project-tools/package-lock.json project-tools/project-browser.mjs project-tools/project-program.mjs /opt/himawari-project/
RUN cd /opt/himawari-project \
 && npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
 && chmod 0755 /opt/himawari-project/project-browser.mjs /opt/himawari-project/project-program.mjs \
 && ln -s /opt/himawari-project/project-browser.mjs /usr/local/bin/himawari-project-browser \
 && ln -s /opt/himawari-project/project-program.mjs /usr/local/bin/himawari-project-program \
 && ln -s /opt/himawari-project/node_modules/.bin/pi /usr/local/bin/pi \
 && pi --version
