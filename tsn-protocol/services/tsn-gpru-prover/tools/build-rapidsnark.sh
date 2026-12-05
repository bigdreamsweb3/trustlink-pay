#!/usr/bin/env bash
set -euo pipefail
umask 077
export LC_ALL=C TZ=UTC SOURCE_DATE_EPOCH=0

fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }
[[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 ]] || fail "Use x86-64 Linux for this build"
for tool in curl tar xz sha256sum cmake cc c++ make m4 readelf awk; do
    command -v "$tool" >/dev/null || fail "$tool is missing"
done

service_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
jobs="${GPRU_BUILD_JOBS:-2}"
[[ "$jobs" =~ ^[1-9][0-9]*$ ]] || fail "GPRU_BUILD_JOBS must be a positive integer"
revision=2921b0eb33369f4d329a6902e97959246b802e6c
ffiasm=aa90166dc4c5a075b835a398e15cc1e06ac90e95
json=350ff4f7ced7c4117eae2fb93df02823c8021fcb

scratch="$(mktemp -d /tmp/tsn-gpru-rapidsnark.XXXXXXXX)"
printf 'Rapidsnark staging directory: %s\n' "$scratch"
archives="$scratch/archives"
mkdir -- "$archives"

fetch() {
    local name="$1" url="$2" digest="$3"
    if [[ -n "${GPRU_RAPIDSNARK_SOURCE_DIR:-}" ]]; then
        cp -- "$GPRU_RAPIDSNARK_SOURCE_DIR/$name" "$archives/$name"
    else
        curl --proto '=https' --tlsv1.2 --fail --location --silent --show-error \
            --retry 2 --max-time 120 --output "$archives/$name" "$url"
    fi
    (cd -- "$archives" && printf '%s  %s\n' "$digest" "$name" | sha256sum -c -)
}

fetch rapidsnark.tar.gz "https://codeload.github.com/iden3/rapidsnark/tar.gz/$revision" \
    fa0f4d4456d53f51e8d5ce720545f11ea90fe190f4a916bad46ae5d9b38e0409
fetch ffiasm.tar.gz "https://codeload.github.com/iden3/ffiasm/tar.gz/$ffiasm" \
    bc6956ad661dc4a75adae544cd2b0e426a8dbb8b30d810e3e002029421141688
fetch json.tar.gz "https://codeload.github.com/nlohmann/json/tar.gz/$json" \
    1ac51d0c2c8456d73f4cbfa29b460a15a29f7ba5759bc6f1b9a01a8766bfc7a8
fetch gmp-6.3.0.tar.xz 'https://ftp.gnu.org/gnu/gmp/gmp-6.3.0.tar.xz' \
    a3c2b80201b89e68616f4ad30bc66aee4927c3ce50e33929ca819d5c43538898

source="$scratch/rapidsnark"
gmp="$scratch/gmp"
mkdir -- "$source" "$gmp" "$scratch/gmp-build"
tar -xf "$archives/rapidsnark.tar.gz" -C "$source" --strip-components=1
mkdir -p -- "$source/depends/ffiasm" "$source/depends/json"
tar -xf "$archives/ffiasm.tar.gz" -C "$source/depends/ffiasm" --strip-components=1
tar -xf "$archives/json.tar.gz" -C "$source/depends/json" --strip-components=1
tar -xf "$archives/gmp-6.3.0.tar.xz" -C "$gmp" --strip-components=1
(
    cd -- "$scratch/gmp-build"
    CC=cc CXX=c++ CFLAGS="-O2 -ffile-prefix-map=$scratch=/usr/src/tsn-rapidsnark" \
        "$gmp/configure" --prefix="$source/depends/gmp/package" --enable-static \
        --disable-shared --with-pic --disable-assembly --disable-fft
    make -j "$jobs"
    make install
)

cmake -S "$source" -B "$scratch/build" -DCMAKE_BUILD_TYPE=Release \
    -DUSE_ASM=OFF -DUSE_OPENMP=OFF \
    "-DCMAKE_C_FLAGS=-ffile-prefix-map=$scratch=/usr/src/tsn-rapidsnark" \
    "-DCMAKE_CXX_FLAGS=-ffile-prefix-map=$scratch=/usr/src/tsn-rapidsnark" \
    -DCMAKE_EXE_LINKER_FLAGS=-Wl,-z,noexecstack
cmake --build "$scratch/build" --target prover --parallel "$jobs"
prover="$scratch/build/src/prover"
[[ -x "$prover" ]] || fail "The standalone prover was not built"
readelf -W -l "$prover" | awk '
    $1 == "GNU_STACK" { count++; safe = ($7 == "RW" && NF == 8) }
    END { exit !(count == 1 && safe) }
' || fail "The standalone prover does not have a non-executable GNU_STACK"

output_root="$service_dir/build/rapidsnark"
for dir in "$service_dir/build" "$output_root"; do
    [[ ! -L "$dir" ]] || fail "Build output is a symlink: $dir"
    mkdir -p -- "$dir"
done
label="v0.0.8-portable-$(date -u +%Y%m%dT%H%M%SZ)"
output="$output_root/$label"
suffix=1
until mkdir -- "$output" 2>/dev/null; do
    [[ -e "$output" || -L "$output" ]] || fail "Cannot create $output"
    suffix=$((suffix + 1))
    output="$output_root/$label-$suffix"
done
mkdir -- "$output/bin" "$output/sources"
cp -- "$prover" "$output/bin/prover"
cp -- "$archives/"*.tar.* "$output/sources/"
cp -- "${BASH_SOURCE[0]}" "$service_dir/tools/rapidsnark-NOTICE.md" "$output/sources/"
{
    printf 'rapidsnark.tag=v0.0.8\nrapidsnark.revision=%s\nffiasm.revision=%s\njson.revision=%s\n' "$revision" "$ffiasm" "$json"
    printf 'profile=linux-x86_64,use-asm-off,use-openmp-off,gmp-6.3.0-static\n'
    for tool in cc c++ make cmake ld; do
        version="$("$tool" --version)"
        printf '%s.version=%s\n' "$tool" "${version%%$'\n'*}"
        sha256sum -- "$(command -v "$tool")"
    done
} > "$output/BUILD-INFO.txt"
(cd -- "$output" && sha256sum -- bin/prover sources/* > SHA256SUMS)
: > "$output/COMPLETE"
printf 'Rapidsnark build: %s\n' "$output"
