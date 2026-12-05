#!/usr/bin/env bash
set -euo pipefail
umask 077
export LC_ALL=C TZ=UTC SOURCE_DATE_EPOCH=0

fail() {
    printf 'Error: %s\n' "$*" >&2
    exit 1
}

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
service_dir="$(cd -- "$script_dir/.." && pwd -P)"
repo_root="$(cd -- "$script_dir/../../../.." && pwd -P)"
circuits="$repo_root/tsn-protocol/programs/gpru/circuits"
includes="$circuits/hidden_head_v1/node_modules"
jobs="${GPRU_BUILD_JOBS:-2}"
selected="${1:-all}"

[[ $# -le 1 ]] || fail "Expected at most one circuit selector"
case "$selected" in
    all) build_name=credit-debit-epoch-exit ;;
    hidden_head_v1) build_name=credit ;;
    hidden_head_tin_debit_v1) build_name=debit ;;
    tcap_epoch_v1) build_name=epoch ;;
    hidden_head_tin_exit_v1) build_name=exit ;;
    *) fail "Unknown circuit: $selected" ;;
esac

for tool in make g++ nasm cmp sha256sum date readelf awk patch find sort xargs; do
    command -v "$tool" >/dev/null || fail "$tool is missing"
done

compiler="$(command -v "${GPRU_CIRCOM:-circom}")" \
    || fail "Set GPRU_CIRCOM to the native Circom 2.1.9 executable"
[[ "$("$compiler" --version)" == "circom compiler 2.1.9" ]] \
    || fail "Expected native Circom 2.1.9"

compiler_digest="$(sha256sum -- "$compiler")"
compiler_digest="${compiler_digest%% *}"
if [[ -n "${GPRU_CIRCOM_SHA256:-}" && "$compiler_digest" != "$GPRU_CIRCOM_SHA256" ]]; then
    fail "Circom executable does not match the supplied SHA-256 pin"
fi

[[ "$jobs" =~ ^[1-9][0-9]*$ ]] || fail "GPRU_BUILD_JOBS must be a positive integer"
[[ -f "$includes/circomlib/circuits/poseidon.circom" ]] \
    || fail "The pinned circomlib installation is missing"

credit_r1cs="$repo_root/protocol-test-runs/private-credit-20261107/credit/main.r1cs"
epoch_r1cs="$repo_root/protocol-test-runs/private-credit-20261107/epoch/main.r1cs"
debit_r1cs="$circuits/hidden_head_tin_debit_v1/build/native-tin-debit/main.r1cs"
exit_r1cs="$circuits/hidden_head_tin_exit_v1/build/native-tin-exit/main.r1cs"

record_tool() {
    local name="$1" binary="$2" version digest
    binary="$(command -v -- "$binary")" || fail "Cannot resolve $name"
    version="$("$binary" --version)"
    digest="$(sha256sum < "$binary")"
    printf '%s.version=%s\n' "$name" "${version%%$'\n'*}"
    printf '%s.sha256=%s\n' "$name" "${digest%% *}"
}

output_root="$service_dir/build/native-witness"
for dir in "$service_dir/build" "$output_root"; do
    [[ ! -L "$dir" ]] || fail "Build output directory is a symlink: $dir"
    mkdir -p -- "$dir"
done
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
output="$output_root/$build_name-$stamp"
suffix=1
until mkdir -- "$output" 2>/dev/null; do
    [[ ! -e "$output" && ! -L "$output" ]] && fail "Cannot create build output: $output"
    suffix=$((suffix + 1))
    output="$output_root/$build_name-$stamp-$suffix"
done
printf 'Build output: %s\nCircom SHA-256: %s\n' "$output" "$compiler_digest"

(
    printf 'selector=%s\ncxx.target=%s\n' "$selected" "$(g++ -dumpmachine)"
    printf 'circom.version=2.1.9\ncircom.sha256=%s\n' "$compiler_digest"
    record_tool g++ g++
    record_tool nasm nasm
    record_tool as "$(g++ -print-prog-name=as)"
    record_tool ld "$(g++ -print-prog-name=ld)"
    record_tool make make
    record_tool patch patch

    cd -- "$repo_root"
    sha256sum -- \
        "${script_dir#"$repo_root"/}/build-native-witness.sh" \
        "${script_dir#"$repo_root"/}/circom-2.1.9-io-def-count.patch" \
        "${circuits#"$repo_root"/}/hidden_head_v1/package-lock.json"
) > "$output/BUILD-INFO.txt"

(
    cd -- "$includes"
    find -L circomlib/circuits -type f -name '*.circom' -print0 |
        sort -z | xargs -0r sha256sum --
) > "$output/CIRCOMLIB.sha256"

build_calculator() {
    local circuit="$1" baseline="$2"
    shift 2
    [[ "$selected" == all || "$selected" == "$circuit" ]] || return 0
    [[ -s "$baseline" ]] || fail "Missing retained R1CS: $baseline"
    local target="$output/$circuit"

    mkdir -- "$target"
    printf '\nBuilding %s\n' "$circuit"
    "$compiler" "$circuits/$circuit/main.circom" \
        --r1cs --sym --c "$@" -o "$target"

    # Circom 2.1.9 reserves the C++ name "main" and emits "main_c".
    local generated="$target/main_c.r1cs" cpp="$target/main_c_cpp"
    [[ -s "$generated" ]] || fail "$circuit compiler did not produce an R1CS"
    if ! cmp -s -- "$baseline" "$generated"; then
        sha256sum -- "$baseline" "$generated" >&2
        fail "$circuit R1CS differs from the retained artifact"
    fi

    if [[ "$circuit" == hidden_head_tin_debit_v1 ]]; then
        # The 2.1.9 C++ runtime allocates ten I/O definitions per template.
        # The generated debit data includes templates with more definitions.
        patch --batch --forward --fuzz=0 --no-backup-if-mismatch \
            "$cpp/main.cpp" "$script_dir/circom-2.1.9-io-def-count.patch" \
            || fail "Unexpected Circom 2.1.9 C++ loader template"
    fi

    # Circom's generated Makefile uses CC for linking and ignores LDFLAGS.
    make -C "$cpp" -j "$jobs" 'CC=g++ -Wl,-z,noexecstack'
    [[ -x "$cpp/main_c" && -s "$cpp/main_c.dat" ]] \
        || fail "$circuit native calculator or data file is missing"
    if ! readelf -W -l "$cpp/main_c" | awk '
        $1 == "GNU_STACK" { count++; writable_stack = ($7 == "RW" && NF == 8) }
        END { exit !(count == 1 && writable_stack) }
    '; then
        fail "$circuit calculator does not have one non-executable GNU_STACK"
    fi

    (
        cd -- "$repo_root"
        sha256sum -- "${baseline#"$repo_root"/}" \
            "${circuits#"$repo_root"/}/$circuit/main.circom"
        case "$circuit" in
            hidden_head_tin_debit_v1|hidden_head_tin_exit_v1)
                sha256sum -- \
                    "${circuits#"$repo_root"/}/hidden_head_tin_debit_v1/primitives.circom"
                ;;
        esac
    ) > "$target/INPUTS.sha256"

    (
        cd -- "$target"
        sha256sum -- main_c.r1cs main_c.sym main_c_cpp/main_c.dat main_c_cpp/main_c
    ) > "$target/SHA256SUMS"

    printf 'R1CS match: %s\nCalculator: %s\n' "$circuit" "$cpp/main_c"
}

build_calculator hidden_head_v1 "$credit_r1cs" -l "$includes"
build_calculator tcap_epoch_v1 "$epoch_r1cs" -l "$includes"
build_calculator hidden_head_tin_debit_v1 "$debit_r1cs" --O2 -l "$includes"
build_calculator hidden_head_tin_exit_v1 "$exit_r1cs" --O2 -l "$circuits" -l "$includes"

: > "$output/COMPLETE"
printf '\nNative witness build complete for %s in %s.\n' "$selected" "$output"
