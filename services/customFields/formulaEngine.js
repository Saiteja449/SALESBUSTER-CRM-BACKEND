/**
 * Safe recursive-descent formula evaluator.
 * Supports arithmetic, comparison, text, logical helpers — NO eval / new Function.
 */

const SAFE_FUNCTIONS = {
  ROUND: (n, d = 0) => Number(Number(n || 0).toFixed(Number(d) || 0)),
  ABS: (n) => Math.abs(Number(n || 0)),
  MIN: (...args) => Math.min(...args.map(Number)),
  MAX: (...args) => Math.max(...args.map(Number)),
  AVG: (...args) => (args.length ? args.reduce((a, b) => a + Number(b || 0), 0) / args.length : 0),
  IF: (cond, a, b) => (cond ? a : b),
  COALESCE: (...args) => args.find((a) => a !== null && a !== undefined && a !== "") ?? null,
  CONCAT: (...args) => args.map((a) => (a ?? "")).join(""),
  UPPER: (s) => String(s ?? "").toUpperCase(),
  LOWER: (s) => String(s ?? "").toLowerCase(),
  TRIM: (s) => String(s ?? "").trim(),
  LEN: (s) => String(s ?? "").length,
};

function tokenize(expr = "") {
  const tokens = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(expr[i + 1] || ""))) {
      let num = "";
      while (i < expr.length && /[0-9.]/.test(expr[i])) num += expr[i++];
      tokens.push({ type: "number", value: Number(num) });
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      let str = "";
      while (i < expr.length && expr[i] !== quote) str += expr[i++];
      if (expr[i] !== quote) throw new Error("Unterminated string literal.");
      i++;
      tokens.push({ type: "string", value: str });
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let id = "";
      while (i < expr.length && /[a-zA-Z0-9_.]/.test(expr[i])) id += expr[i++];
      tokens.push({ type: "ident", value: id });
      continue;
    }
    const two = expr.slice(i, i + 2);
    if (["==", "!=", ">=", "<="].includes(two)) {
      tokens.push({ type: "op", value: two });
      i += 2;
      continue;
    }
    if ("+-*/(),><".includes(ch)) {
      tokens.push({ type: ch === "(" || ch === ")" || ch === "," ? ch : "op", value: ch });
      i++;
      continue;
    }
    throw new Error(`Unsupported token "${ch}" in formula.`);
  }
  return tokens;
}

export function evaluateFormula(expression, context = {}) {
  const expr = String(expression || "").trim();
  if (!expr) return null;
  if (expr.length > 500) throw new Error("Formula expression too long.");

  const tokens = tokenize(expr);
  let pos = 0;

  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const parseComparison = () => {
    let left = parseAdditive();
    while (peek()?.type === "op" && ["==", "!=", ">", "<", ">=", "<="].includes(peek().value)) {
      const op = consume().value;
      const right = parseAdditive();
      if (op === "==") left = left === right;
      else if (op === "!=") left = left !== right;
      else if (op === ">") left = Number(left) > Number(right);
      else if (op === "<") left = Number(left) < Number(right);
      else if (op === ">=") left = Number(left) >= Number(right);
      else if (op === "<=") left = Number(left) <= Number(right);
    }
    return left;
  };

  const parseAdditive = () => {
    let left = parseMultiplicative();
    while (peek()?.type === "op" && (peek().value === "+" || peek().value === "-")) {
      const op = consume().value;
      const right = parseMultiplicative();
      if (op === "+") {
        left = typeof left === "string" || typeof right === "string"
          ? `${left ?? ""}${right ?? ""}`
          : Number(left || 0) + Number(right || 0);
      } else {
        left = Number(left || 0) - Number(right || 0);
      }
    }
    return left;
  };

  const parseMultiplicative = () => {
    let left = parsePrimary();
    while (peek()?.type === "op" && (peek().value === "*" || peek().value === "/")) {
      const op = consume().value;
      const right = parsePrimary();
      if (op === "*") left = Number(left || 0) * Number(right || 0);
      else {
        const denom = Number(right || 0);
        if (denom === 0) return null; // Safe division-by-zero handling
        left = Number(left || 0) / denom;
      }
    }
    return left;
  };

  const parsePrimary = () => {
    const tok = peek();
    if (!tok) throw new Error("Unexpected end of formula.");
    if (tok.type === "number" || tok.type === "string") {
      consume();
      return tok.value;
    }
    if (tok.type === "op" && tok.value === "-") {
      consume();
      return -Number(parsePrimary() || 0);
    }
    if (tok.type === "(") {
      consume();
      const val = parseComparison();
      if (peek()?.type !== ")") throw new Error("Missing closing parenthesis.");
      consume();
      return val;
    }
    if (tok.type === "ident") {
      consume();
      if (peek()?.type === "(") {
        const fn = SAFE_FUNCTIONS[tok.value.toUpperCase()];
        if (!fn) throw new Error(`Function "${tok.value}" is not allowed.`);
        consume();
        const args = [];
        if (peek()?.type !== ")") {
          do {
            args.push(parseComparison());
          } while (peek()?.type === "," && consume());
        }
        if (peek()?.type !== ")") throw new Error("Missing closing parenthesis in function call.");
        consume();
        return fn(...args);
      }
      if (tok.value === "true") return true;
      if (tok.value === "false") return false;
      if (tok.value === "null") return null;
      return context[tok.value] ?? null;
    }
    throw new Error(`Unexpected token "${tok.value}" in formula.`);
  };

  const result = parseComparison();
  if (pos < tokens.length) throw new Error("Unexpected trailing tokens in formula.");
  return result;
}
