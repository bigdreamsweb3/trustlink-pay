import { ComputeBudgetProgram, type TransactionInstruction } from "@solana/web3.js";

/** Wallet fee settings may not reference accounts or repeat a setting. */
export function walletComputeBudgetError(instructions: readonly TransactionInstruction[]) {
  const seen = new Set<number>();
  for (const instruction of instructions) {
    const tag = instruction.data[0];
    const size = tag === 3 ? 9 : tag === 1 || tag === 2 || tag === 4 ? 5 : 0;
    if (!instruction.programId.equals(ComputeBudgetProgram.programId) || instruction.keys.length !== 0
        || tag === undefined || size === 0 || instruction.data.length !== size || seen.has(tag)) {
      return "EXTRA_INSTRUCTION_INVALID";
    }
    seen.add(tag);
    if (tag !== 3) {
      const value = instruction.data.readUInt32LE(1);
      if ((tag === 1 && (value < 32 * 1024 || value > 256 * 1024 || value % 1024 !== 0))
          || ((tag === 2 || tag === 4) && value === 0)) {
        return "COMPUTE_BUDGET_INVALID";
      }
    }
  }
}
