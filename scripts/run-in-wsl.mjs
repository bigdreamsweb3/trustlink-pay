import { spawnSync } from "node:child_process";

export function runInWsl({ distribution = "Ubuntu", forwardEnv = [] } = {}) {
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
    const env = { ...process.env };
    const forwarded = (env.WSLENV ?? "").split(":").filter(Boolean);
    for (const name of forwardEnv) {
        if (env[name] === undefined || forwarded.some((entry) => entry.split("/")[0] === name)) continue;
        const flags = /^[A-Za-z]:[\\/]/.test(env[name]) ? "up" : "u";
        forwarded.push(`${name}/${flags}`);
    }
    if (forwarded.length) env.WSLENV = forwarded.join(":");

    const result = spawnSync(
        "wsl.exe",
        [
            "--distribution", distribution,
            "--cd", process.cwd(),
            "--exec", "bash", "-lic", command,
            "wsl-node", scriptPath, ...scriptArgs,
        ],
        { stdio: "inherit", env },
    );

    if (result.error) throw result.error;
    process.exit(result.status ?? 1);
}
