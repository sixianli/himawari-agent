const LIMIT = 4000;

function describe(error) {
  const head = [error.name, error.message].filter(Boolean).join(": ");
  const stack = typeof error.stack === "string" ? error.stack : "";
  const text = stack.includes(error.message ?? "") ? stack : `${head}\n${stack}`;
  const cause = error.cause ? `\nCaused by: ${describe(error.cause)}` : "";
  return `${text.trim()}${cause}`.slice(0, LIMIT);
}

export default class UnhandledErrorsReporter {
  onTestRunEnd(_testModules, unhandledErrors) {
    if (!unhandledErrors || unhandledErrors.length === 0) return;
    const lines = [`CI_UNHANDLED_ERRORS count=${unhandledErrors.length}`];
    unhandledErrors.forEach((error, index) => {
      lines.push(`CI_UNHANDLED_ERROR ${index + 1}/${unhandledErrors.length}`);
      lines.push(describe(error));
    });
    lines.push(
      "CI_UNHANDLED_ERRORS_HELP vitest exits 1 for an error nobody caught even when every test passed; the error above is the cause (a missing error listener, a promise nobody awaited, a timer that threw after its test ended)",
    );
    process.stderr.write(`${lines.join("\n")}\n`);
  }
}
