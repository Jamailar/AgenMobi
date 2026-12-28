#!/bin/bash
# Build an isolated, relocatable, LGPL-oriented media toolchain. No system ffmpeg.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
arch=${1:-$(node -p process.arch)}
case "$arch" in arm64) cpu=arm64;; x64) cpu=x86_64;; *) exit 2;; esac
src="$root/.m0/media-src"
dest="$root/.m0/media/$arch"
temp=$(mktemp -d /tmp/agenmobi-media.XXXXXXXX)
trap 'rm -rf "$temp"' EXIT
prefix="$temp/prefix"
out="$temp/stage"
mkdir -p "$src" "$out/Helpers" "$out/Frameworks" "$out/Resources/media"
notices="$out/Resources/media"
while read -r hash url; do
  name=${url##*/}
  if ! test -f "$src/$name"; then
    curl --proto '=https' --proto-redir '=https' -fsSL --max-time 180 --retry 2 "$url" -o "$temp/$name"
    echo "$hash  $temp/$name" | shasum -a 256 -c -
    mv "$temp/$name" "$src/$name"
  fi
  echo "$hash  $src/$name" | shasum -a 256 -c -
  tar xf "$src/$name" -C "$temp"
done < scripts/media-sources.lock
cp scripts/media-sources.lock scripts/build-media.sh "$notices/"
cd "$temp"
export MACOSX_DEPLOYMENT_TARGET=12.0
export CC="clang -arch $cpu" CXX="clang++ -arch $cpu"
export LDFLAGS="-Wl,-headerpad_max_install_names" PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig" PKG_CONFIG_PATH=""
build_lib() {
  local dir=$1; shift
  meson setup "$dir/build" "$dir" --prefix "$prefix" --libdir lib --buildtype release --default-library shared \
    --wrap-mode=nofallback -Dauto_features=disabled "$@"
  ninja -C "$dir/build" -j6 install
}
build_lib freetype-*/ -Dharfbuzz=disabled -Dzlib=internal
build_lib fribidi-*/ -Ddocs=false -Dbin=false -Dtests=false
build_lib harfbuzz-*/ -Dtests=disabled -Dutilities=disabled -Dfreetype=enabled
build_lib libass-*/ -Dcoretext=enabled
cp freetype-*/docs/FTL.TXT "$notices/FreeType.txt"
for lib in fribidi harfbuzz libass; do cp "$lib"-*/COPYING "$notices/$lib.txt"; done
cd ffmpeg-*/
cp COPYING.LGPLv2.1 LICENSE.md "$notices/"
./configure --prefix="$prefix" --arch="$cpu" --target-os=darwin --cc="$CC" --cxx="$CXX" \
  --extra-ldflags="$LDFLAGS" --disable-autodetect --disable-static --enable-shared --disable-doc --disable-debug \
  --disable-everything --enable-libass --enable-videotoolbox --enable-zlib --enable-pthreads --enable-network \
  --enable-protocol=file,pipe,fd,tcp,rtmp --enable-indev=lavfi \
  --enable-demuxer=mov,flv,matroska,ass,srt,aac,mp3,wav,image2,concat \
  --enable-muxer=mp4,mov,flv,null,framehash,rawvideo,image2,image2pipe,hash,wav,pcm_s16le \
  --enable-parser=h264,hevc,aac,mpegaudio,vp9,opus \
  --enable-decoder=h264,hevc,aac,mp3,mp3float,alac,pcm_s16le,pcm_s16be,pcm_f32le,prores,mpeg4,ass,ssa,subrip,mov_text,rawvideo,wrapped_avframe,png,mjpeg,vp9,opus \
  --enable-encoder=h264_videotoolbox,aac,rawvideo,wrapped_avframe,png,mjpeg,pcm_s16le,ass \
  --enable-filter=scale,pad,crop,transpose,hflip,vflip,rotate,setsar,fps,format,aformat,aresample,asetpts,setpts,settb,asettb,concat,trim,atrim,apad,ass,subtitles,split,asplit,overlay,volume,color,testsrc2,anullsrc,sine,hue,select,showinfo,astats,ametadata,ashowinfo,anullsink,nullsink,null,anull
make -j8
make install
cd "$prefix"
cp bin/ffmpeg bin/ffprobe "$out/Helpers/"
for lib in lib/*.dylib; do
  test -L "$lib" && continue
  id=$(otool -D "$lib" | tail -1)
  cp "$lib" "$out/Frameworks/${id##*/}"
done
for f in "$out"/{Helpers/*,Frameworks/*.dylib}; do
  chmod u+w "$f"
  base=@loader_path/../Frameworks
  if [[ $f == *.dylib ]]; then
    base=@loader_path
    install_name_tool -id "$base/${f##*/}" "$f"
  fi
  while read -r dep; do
    case "$dep" in
      /usr/lib/*|/System/Library/*|@loader_path/*) continue;;
      "$prefix"/lib/*|@rpath/*)
        test -f "$out/Frameworks/${dep##*/}"
        install_name_tool -change "$dep" "$base/${dep##*/}" "$f";;
      *) echo "Unexpected dependency: $dep" >&2; exit 1;;
    esac
  done < <(otool -L "$f" | tail -n +2 | awk '{print $1}')
  lipo "$f" -verify_arch "$cpu"
  codesign --force -s - "$f"
done
"$out/Helpers/ffmpeg" -version
"$out/Helpers/ffprobe" -version
cd "$out"
shasum -a 256 Helpers/* Frameworks/* Resources/media/* > "$temp/checksums"
mv "$temp/checksums" "$notices/checksums"
mkdir -p "$(dirname "$dest")"
rm -rf "$dest"
mv "$out" "$dest"
