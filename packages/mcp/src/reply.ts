// Tool results: JSON text, with bigints as decimal strings. Errors come back as results, never thrown.
export function json(value: unknown) {
  return {
    content: [
      { type: "text" as const, text: JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2) },
    ],
  };
}

export async function safely(run: () => Promise<unknown>) {
  try {
    return json(await run());
  } catch (err) {
    return { ...json({ status: "error", reason: err instanceof Error ? err.message : String(err) }), isError: true };
  }
}
