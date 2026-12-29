# Nexus Sandbox image — isolated pentest/bug-bounty/dev workspace used by companion/nexus-runner.
#
# Build:
#   docker build -t nexus-sandbox:latest companion/nexus-runner
#   # or, from companion/nexus-runner:
#   npm run sandbox:build
#
# The runner mounts a per-engagement named volume at /workspace and launches
# this image with a read-only rootfs, --cap-drop ALL, no-new-privileges,
# resource limits, and network disabled by default. The container runs as the
# unprivileged `sandbox` user (no sudo / apt install by design) and ships with
# a prebuilt toolkit: core/dev tools, Python 3, Node 24, security scanners,
# web fuzzers, crawlers, DNS/subdomain enumeration, AD tooling, wordlists
# (SecLists + dirb), and preinstalled nuclei templates.

# ---------------------------------------------------------------------------
# Stage 1: build small Go tools that have no (or incomplete) release binaries
# ---------------------------------------------------------------------------
FROM golang:1.25-bookworm AS gobuilder

ENV CGO_ENABLED=0 \
    GOBIN=/out

RUN mkdir -p /out /patterns \
    && go install github.com/PentestPad/subzy@v1.2.1 \
    && go install github.com/tomnomnom/assetfinder@v0.1.1 \
    && go install github.com/tomnomnom/gf@latest \
    && go install github.com/tomnomnom/waybackurls@latest \
    && go install github.com/tomnomnom/httprobe@latest \
    && go install github.com/tomnomnom/anew@latest \
    && go install github.com/tomnomnom/unfurl@latest \
    && go install github.com/ropnop/kerbrute@v1.0.3 \
    && git clone --depth 1 https://github.com/tomnomnom/gf.git /tmp/gf \
    && git clone --depth 1 https://github.com/1ndianl33t/Gf-Patterns.git /tmp/gf-patterns \
    && cp /tmp/gf/examples/*.json /patterns/ \
    && (cp /tmp/gf-patterns/*.json /patterns/ 2>/dev/null || true)

# ---------------------------------------------------------------------------
# Stage 2: runtime sandbox image
# ---------------------------------------------------------------------------
FROM debian:bookworm-slim

ARG TARGETARCH=amd64
ARG NODE_VERSION=24.24.0
ARG NUCLEI_VERSION=3.11.1
ARG SUBFINDER_VERSION=2.17.0
ARG HTTPX_VERSION=1.13.1
ARG AMASS_VERSION=5.1.3
ARG GITLEAKS_VERSION=8.30.1
ARG KATANA_VERSION=1.9.0
ARG NAABU_VERSION=2.8.0
ARG DNSX_VERSION=1.3.1
ARG TLSX_VERSION=1.5.0
ARG NOTIFY_VERSION=1.0.7
ARG SHUFFLEDNS_VERSION=1.2.1
ARG CDNCHECK_VERSION=1.4.0
ARG ALTERX_VERSION=0.1.0
ARG UNCOVER_VERSION=1.2.1
ARG PROXIFY_VERSION=0.0.16
ARG INTERACTSH_VERSION=1.4.1
ARG FFUF_VERSION=2.3.0
ARG GOBUSTER_VERSION=3.8.2
ARG FEROXBUSTER_VERSION=2.14.0
ARG DALFOX_VERSION=3.3.0
ARG GAU_VERSION=2.2.4

ENV DEBIAN_FRONTEND=noninteractive

# Core/dev + networking + classic pentest packages from Debian bookworm.
RUN rm -f /etc/dpkg/dpkg.cfg.d/docker \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
        bash \
        build-essential \
        ca-certificates \
        curl \
        wget \
        git \
        pkg-config \
        jq \
        file \
        xxd \
        vim-tiny \
        nano \
        less \
        man-db \
        manpages \
        manpages-dev \
        python3 \
        python3-pip \
        python3-venv \
        python3-dev \
        netcat-openbsd \
        dnsutils \
        iputils-ping \
        iproute2 \
        net-tools \
        whois \
        procps \
        psmisc \
        tree \
        unzip \
        zip \
        xz-utils \
        openssl \
        nmap \
        perl \
        libnet-ssleay-perl \
        libjson-perl \
        ruby \
        ruby-dev \
        libxml2-dev \
        libxslt1-dev \
        zlib1g-dev \
        dirb \
        wfuzz \
        sqlmap \
        whatweb \
        dnsenum \
        dnsrecon \
        smbclient \
        ldap-utils \
        hydra \
        john \
        hashcat \
    && apt-get install -y --reinstall --no-install-recommends \
        bash \
        coreutils \
        tar \
        gzip \
        grep \
        sed \
        findutils \
        diffutils \
        util-linux \
    && rm -rf /var/lib/apt/lists/* \
    && rm -f /usr/lib/python*/EXTERNALLY-MANAGED

# Catch-all: every tool requested that has a release binary (arch-aware),
# plus Node.js LTS. The tiny helper functions unpack each archive and install
# the first matching executable into /usr/local/bin.
RUN set -eux; \
    case "${TARGETARCH}" in \
      amd64) go_arch="amd64"; node_arch="x64"; gitleaks_arch="x64"; amass_arch="amd64"; ferox_arch="x86_64"; gobuster_arch="x86_64"; dalfox_arch="x86_64" ;; \
      arm64) go_arch="arm64"; node_arch="arm64"; gitleaks_arch="arm64"; amass_arch="arm64"; ferox_arch="aarch64"; gobuster_arch="arm64"; dalfox_arch="aarch64" ;; \
      *) echo "Unsupported architecture: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    tmp="$(mktemp -d)"; \
    cd "$tmp"; \
    fetch_zip() { \
      url="$1"; name="$2"; \
      mkdir -p "d_$name"; \
      curl -fsSL -o "$name.zip" "$url"; \
      unzip -q "$name.zip" -d "d_$name"; \
      bin="$(find "d_$name" -type f -name "$name" | head -n 1)"; \
      test -n "$bin"; \
      install -m 0755 "$bin" "/usr/local/bin/$name"; \
    }; \
    fetch_tar() { \
      url="$1"; name="$2"; \
      mkdir -p "d_$name"; \
      curl -fsSL -o "$name.tar.gz" "$url"; \
      tar -xzf "$name.tar.gz" -C "d_$name"; \
      bin="$(find "d_$name" -type f -name "$name" | head -n 1)"; \
      test -n "$bin"; \
      install -m 0755 "$bin" "/usr/local/bin/$name"; \
    }; \
    # ProjectDiscovery suite (release zips)
    fetch_zip "https://github.com/projectdiscovery/nuclei/releases/download/v${NUCLEI_VERSION}/nuclei_${NUCLEI_VERSION}_linux_${go_arch}.zip" nuclei; \
    fetch_zip "https://github.com/projectdiscovery/subfinder/releases/download/v${SUBFINDER_VERSION}/subfinder_${SUBFINDER_VERSION}_linux_${go_arch}.zip" subfinder; \
    fetch_zip "https://github.com/projectdiscovery/httpx/releases/download/v${HTTPX_VERSION}/httpx_${HTTPX_VERSION}_linux_${go_arch}.zip" httpx; \
    fetch_zip "https://github.com/projectdiscovery/katana/releases/download/v${KATANA_VERSION}/katana_${KATANA_VERSION}_linux_${go_arch}.zip" katana; \
    fetch_zip "https://github.com/projectdiscovery/naabu/releases/download/v${NAABU_VERSION}/naabu_${NAABU_VERSION}_linux_${go_arch}.zip" naabu; \
    fetch_zip "https://github.com/projectdiscovery/dnsx/releases/download/v${DNSX_VERSION}/dnsx_${DNSX_VERSION}_linux_${go_arch}.zip" dnsx; \
    fetch_zip "https://github.com/projectdiscovery/tlsx/releases/download/v${TLSX_VERSION}/tlsx_${TLSX_VERSION}_linux_${go_arch}.zip" tlsx; \
    fetch_zip "https://github.com/projectdiscovery/notify/releases/download/v${NOTIFY_VERSION}/notify_${NOTIFY_VERSION}_linux_${go_arch}.zip" notify; \
    fetch_zip "https://github.com/projectdiscovery/shuffledns/releases/download/v${SHUFFLEDNS_VERSION}/shuffledns_${SHUFFLEDNS_VERSION}_linux_${go_arch}.zip" shuffledns; \
    fetch_zip "https://github.com/projectdiscovery/cdncheck/releases/download/v${CDNCHECK_VERSION}/cdncheck_${CDNCHECK_VERSION}_linux_${go_arch}.zip" cdncheck; \
    fetch_zip "https://github.com/projectdiscovery/alterx/releases/download/v${ALTERX_VERSION}/alterx_${ALTERX_VERSION}_linux_${go_arch}.zip" alterx; \
    fetch_zip "https://github.com/projectdiscovery/uncover/releases/download/v${UNCOVER_VERSION}/uncover_${UNCOVER_VERSION}_linux_${go_arch}.zip" uncover; \
    fetch_zip "https://github.com/projectdiscovery/proxify/releases/download/v${PROXIFY_VERSION}/proxify_${PROXIFY_VERSION}_linux_${go_arch}.zip" proxify; \
    fetch_zip "https://github.com/projectdiscovery/interactsh/releases/download/v${INTERACTSH_VERSION}/interactsh-client_${INTERACTSH_VERSION}_linux_${go_arch}.zip" interactsh-client; \
    # Discovery / fuzzing / crawling
    fetch_tar "https://github.com/ffuf/ffuf/releases/download/v${FFUF_VERSION}/ffuf_${FFUF_VERSION}_linux_${go_arch}.tar.gz" ffuf; \
    fetch_tar "https://github.com/OJ/gobuster/releases/download/v${GOBUSTER_VERSION}/gobuster_Linux_${gobuster_arch}.tar.gz" gobuster; \
    fetch_zip "https://github.com/epi052/feroxbuster/releases/download/v${FEROXBUSTER_VERSION}/${ferox_arch}-linux-feroxbuster.zip" feroxbuster; \
    fetch_tar "https://github.com/hahwul/dalfox/releases/download/v${DALFOX_VERSION}/dalfox-v${DALFOX_VERSION}-linux-${dalfox_arch}.tar.gz" dalfox; \
    fetch_tar "https://github.com/lc/gau/releases/download/v${GAU_VERSION}/gau_${GAU_VERSION}_linux_${go_arch}.tar.gz" gau; \
    # DNS/subdomain + secrets
    fetch_tar "https://github.com/owasp-amass/amass/releases/download/v${AMASS_VERSION}/amass_linux_${amass_arch}.tar.gz" amass; \
    fetch_tar "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_${gitleaks_arch}.tar.gz" gitleaks; \
    # Node.js LTS
    curl -fsSL -o node.tar.gz "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${node_arch}.tar.gz"; \
    tar -xzf node.tar.gz -C /usr/local --strip-components=1; \
    rm -rf "$tmp"; \
    # ProjectDiscovery httpx is installed under its Kali-compatible alias too
    ln -sf /usr/local/bin/httpx /usr/local/bin/httpx-toolkit

# Go tools built in stage 1 (subzy, assetfinder, gf, waybackurls, httprobe,
# anew, unfurl, kerbrute) + gf patterns.
COPY --from=gobuilder /out/ /usr/local/bin/
COPY --from=gobuilder /patterns /usr/share/gf/patterns

# Nikto (Perl web scanner), Commix (command injection), enum4linux-ng (AD/SMB).
RUN git clone --depth 1 --branch 2.6.1 https://github.com/sullo/nikto.git /opt/nikto \
    && printf '%s\n' '#!/bin/sh' 'exec perl /opt/nikto/program/nikto.pl -config /opt/nikto/program/nikto.conf "$@"' > /usr/local/bin/nikto \
    && chmod 0755 /usr/local/bin/nikto \
    && git clone --depth 1 https://github.com/commixproject/commix.git /opt/commix \
    && printf '%s\n' '#!/bin/sh' 'exec python3 /opt/commix/commix.py "$@"' > /usr/local/bin/commix \
    && chmod 0755 /usr/local/bin/commix \
    && git clone --depth 1 https://github.com/cddmp/enum4linux-ng.git /opt/enum4linux-ng

# Python pentest toolkit in an isolated virtualenv. Its bin directory is added
# to the END of PATH so it never shadows system python3/pip or the Go httpx.
RUN python3 -m venv /opt/pentest-venv \
    && /opt/pentest-venv/bin/pip install --no-cache-dir --upgrade pip \
    && /opt/pentest-venv/bin/pip install --no-cache-dir \
        impacket \
        ldap3 \
        PyYAML \
        arjun \
        wafw00f \
        certipy-ad \
        "git+https://github.com/maurosoria/dirsearch.git@v0.5.0" \
    && printf '%s\n' '#!/bin/sh' 'exec /opt/pentest-venv/bin/python /opt/enum4linux-ng/enum4linux-ng.py "$@"' > /usr/local/bin/enum4linux-ng \
    && chmod 0755 /usr/local/bin/enum4linux-ng

# WPScan (Ruby) — installed after Ruby runtime from apt.
RUN gem install wpscan --no-document \
    && rm -rf /usr/local/lib/ruby/gems/*/cache/*.gem \
    && wpscan --version

# Semgrep in an isolated virtualenv so it does not pollute the system Python.
RUN python3 -m venv /opt/semgrep-venv \
    && /opt/semgrep-venv/bin/pip install --no-cache-dir --upgrade pip \
    && /opt/semgrep-venv/bin/pip install --no-cache-dir semgrep \
    && ln -s /opt/semgrep-venv/bin/semgrep /usr/local/bin/semgrep

# Preinstall nuclei templates so scanning works offline out of the box.
# Download the repository tarball directly (the built-in updater relies on
# the GitHub API, which is rate-limited on shared build IPs and exits 0 even
# when the download fails).
RUN mkdir -p /opt/nuclei-templates \
    && curl -fsSL https://github.com/projectdiscovery/nuclei-templates/archive/refs/heads/main.tar.gz \
       | tar -xz -C /opt/nuclei-templates --strip-components=1 \
    && test -d /opt/nuclei-templates/http \
    && chmod -R a+rX /opt/nuclei-templates

# Curated SecLists wordlists (read-only, baked into the image).
RUN set -eux; \
    base="https://raw.githubusercontent.com/danielmiessler/SecLists/master"; \
    dst="/usr/share/wordlists/seclists"; \
    mkdir -p "$dst/Discovery/Web-Content/api" "$dst/Discovery/DNS" "$dst/Passwords/Common-Credentials" "$dst/Usernames" "$dst/Fuzzing/XSS" "$dst/Fuzzing/SQLi"; \
    curl -fsSL "$base/Discovery/Web-Content/common.txt" -o "$dst/Discovery/Web-Content/common.txt"; \
    curl -fsSL "$base/Discovery/Web-Content/raft-medium-directories.txt" -o "$dst/Discovery/Web-Content/raft-medium-directories.txt"; \
    curl -fsSL "$base/Discovery/Web-Content/raft-medium-files.txt" -o "$dst/Discovery/Web-Content/raft-medium-files.txt"; \
    curl -fsSL "$base/Discovery/Web-Content/raft-medium-words.txt" -o "$dst/Discovery/Web-Content/raft-medium-words.txt"; \
    curl -fsSL "$base/Discovery/Web-Content/DirBuster-2007_directory-list-2.3-medium.txt" -o "$dst/Discovery/Web-Content/directory-list-2.3-medium.txt"; \
    curl -fsSL "$base/Discovery/Web-Content/api/api-endpoints.txt" -o "$dst/Discovery/Web-Content/api/api-endpoints.txt"; \
    curl -fsSL "$base/Discovery/DNS/subdomains-top1million-5000.txt" -o "$dst/Discovery/DNS/subdomains-top1million-5000.txt"; \
    curl -fsSL "$base/Passwords/Common-Credentials/10k-most-common.txt" -o "$dst/Passwords/Common-Credentials/10k-most-common.txt"; \
    curl -fsSL "$base/Usernames/top-usernames-shortlist.txt" -o "$dst/Usernames/top-usernames-shortlist.txt"; \
    curl -fsSL "$base/Fuzzing/XSS/robot-friendly/XSS-Jhaddix.txt" -o "$dst/Fuzzing/XSS/XSS-Jhaddix.txt"; \
    curl -fsSL "$base/Fuzzing/Databases/SQLi/Generic-SQLi.txt" -o "$dst/Fuzzing/SQLi/Generic-SQLi.txt"; \
    ln -sf "$dst/Discovery/Web-Content/common.txt" /usr/share/wordlists/common.txt; \
    ln -sf "$dst/Discovery/Web-Content/raft-medium-directories.txt" /usr/share/wordlists/raft-medium-directories.txt; \
    ln -sf "$dst/Discovery/Web-Content/directory-list-2.3-medium.txt" /usr/share/wordlists/directory-list-2.3-medium.txt; \
    ln -sf "$dst/Discovery/DNS/subdomains-top1million-5000.txt" /usr/share/wordlists/subdomains-5000.txt; \
    ln -sf "$dst/Passwords/Common-Credentials/10k-most-common.txt" /usr/share/wordlists/passwords-top-10000.txt

# nuclei v3.11 does not follow a symlinked default template directory, so wrap
# the binary to use the baked-in /opt/nuclei-templates unless the caller picks
# their own templates/workflows or runs a non-scanning command. Always pin the
# template directory and disable update checks: otherwise nuclei looks at
# $HOME/nuclei-templates, treats it as "not installed", and silently tries to
# download a second template tree into the writable /workspace volume.
RUN mv /usr/local/bin/nuclei /usr/local/bin/nuclei.real \
    && printf '%s\n' \
      '#!/bin/sh' \
      'scan=1' \
      'add_templates=1' \
      'has_template_dir=0' \
      'has_update_check=0' \
      'for arg in "$@"; do' \
      '  case "$arg" in' \
      '    -version|-h|-help|--help|-update-templates|-ut|-reset) scan=0 ;;' \
      '    -t|-t=*|-templates|-templates=*|-w|-w=*|-workflow|-workflow=*) add_templates=0 ;;' \
      '    -ud|-ud=*|-update-template-dir|-update-template-dir=*|--update-template-dir|--update-template-dir=*) has_template_dir=1; add_templates=0 ;;' \
      '    -duc|-disable-update-check|--disable-update-check) has_update_check=1 ;;' \
      '  esac' \
      'done' \
      'if [ "$scan" = "1" ]; then' \
      '  if [ "$add_templates" = "1" ]; then' \
      '    set -- -t /opt/nuclei-templates "$@"' \
      '  fi' \
      '  if [ "$has_template_dir" = "0" ]; then' \
      '    set -- -ud /opt/nuclei-templates "$@"' \
      '  fi' \
      '  if [ "$has_update_check" = "0" ]; then' \
      '    set -- -duc "$@"' \
      '  fi' \
      'fi' \
      'exec /usr/local/bin/nuclei.real "$@"' > /usr/local/bin/nuclei \
    && chmod 0755 /usr/local/bin/nuclei \
    && nuclei -version >/dev/null

# Debian's /etc/profile replaces PATH for non-root users, which would drop
# /usr/sbin (john), /opt/pentest-venv/bin (dirsearch, arjun, wafw00f, impacket,
# certipy) and ~/.local/bin (pip --user / npm -g scripts). Restore them after
# profile runs, and materialize gf patterns into the workspace on first run.
RUN printf '%s\n' \
      'PATH="/workspace/.local/bin:$PATH:/usr/sbin:/sbin:/opt/pentest-venv/bin"' \
      'export PATH' \
      'mkdir -p "$HOME/.john" 2>/dev/null || true' \
      'if [ -d /usr/share/gf/patterns ] && [ ! -e "$HOME/.gf" ]; then' \
      '  mkdir -p "$HOME/.gf" 2>/dev/null || true' \
      '  cp -r /usr/share/gf/patterns/. "$HOME/.gf/" 2>/dev/null || true' \
      'fi' > /etc/profile.d/nexus-sandbox.sh \
    && chmod 0644 /etc/profile.d/nexus-sandbox.sh

RUN useradd --uid 1000 --create-home --shell /bin/bash sandbox \
    && mkdir -p /workspace/.john \
    && chown -R sandbox:sandbox /workspace \
    && ln -s /workspace/.john /home/sandbox/.john \
    && ln -s /workspace/.gf /home/sandbox/.gf

ENV HOME=/workspace \
    TMPDIR=/tmp \
    WORDLISTS=/usr/share/wordlists \
    SECLISTS=/usr/share/wordlists/seclists \
    SEMGREP_ENABLE_VERSION_CHECK=0 \
    SEMGREP_SEND_METRICS=off \
    PATH="/workspace/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/opt/pentest-venv/bin"

USER sandbox
WORKDIR /workspace

CMD ["sleep", "infinity"]
