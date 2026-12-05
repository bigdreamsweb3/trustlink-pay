import { spawnSync } from "node:child_process";

export function runInWsl({ distribution = "Ubuntu" } = {}) {
    if (process.platform !== "win32") return;

    const [, scriptPath, ...scriptArgs] = process.argv;
    if (!scriptPath) {
        throw new Error("runInWsl() requires a Node.js entry script.");
    }

    const command = `
    script_path="$(wslpath -u "$1")" || exit 1
    shift
    exec node "$script_path" "$@"
  `;

    const result = spawnSync(
        "wsl.exe",
        [
            "--distribution", distribution,
            "--cd", process.cwd(),
            "--exec", "bash", "-lic", command,
            "wsl-node", scriptPath, ...scriptArgs,
        ],
        { stdio: "inherit" },
    );

    if (result.error) throw result.error;
    process.exit(result.status ?? 1);
}