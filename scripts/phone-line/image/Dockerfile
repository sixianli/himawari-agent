FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09 AS build

ARG ASTERISK_VERSION=22.12.0
ARG ASTERISK_SHA256=f8b2ba98aac6c4ff3376bc0a2868bea6ed577ca684efb7ec739ae6e8ce6e35e2

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      build-essential bzip2 ca-certificates curl libedit-dev libssl-dev libsqlite3-dev \
      libxml2-dev patch pkg-config uuid-dev wget \
 && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL --retry 3 -o /tmp/asterisk.tar.gz \
      "https://downloads.asterisk.org/pub/telephony/asterisk/releases/asterisk-${ASTERISK_VERSION}.tar.gz" \
 && echo "${ASTERISK_SHA256}  /tmp/asterisk.tar.gz" | sha256sum -c - \
 && mkdir /src \
 && tar -xzf /tmp/asterisk.tar.gz --strip-components=1 -C /src

WORKDIR /src
COPY modules.txt /tmp/modules.txt
RUN ./configure --with-pjproject-bundled --with-jansson-bundled --prefix=/opt/asterisk --sysconfdir=/etc --localstatedir=/var >/dev/null \
 && make menuselect.makeopts >/dev/null \
 && for category in ADDONS APPS BRIDGES CDR CEL CHANNELS CODECS FORMATS FUNCS PBX RES TESTS UTILS AGIS CORE_SOUNDS MOH EXTRA_SOUNDS; do \
      menuselect/menuselect --disable-category "MENUSELECT_$category" menuselect.makeopts; \
    done \
 && menuselect/menuselect --disable BUILD_NATIVE menuselect.makeopts \
 && while read -r module; do menuselect/menuselect --enable "$module" menuselect.makeopts || exit 1; done < /tmp/modules.txt \
 && make -j"$(nproc)" >/dev/null \
 && make install >/dev/null \
 && while read -r module; do test -f "/opt/asterisk/lib/asterisk/modules/$module.so" || { echo "missing $module" >&2; exit 1; }; done < /tmp/modules.txt

FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates libedit2 libsqlite3-0 libssl3t64 libuuid1 libxml2 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /opt/asterisk /opt/asterisk
COPY --from=build /var/lib/asterisk /var/lib/asterisk
RUN echo /opt/asterisk/lib > /etc/ld.so.conf.d/asterisk.conf && ldconfig && ! ldd /opt/asterisk/sbin/asterisk | grep "not found"
ENTRYPOINT ["/opt/asterisk/sbin/asterisk", "-f", "-C", "/etc/asterisk/asterisk.conf"]
