/**
 * Conditional Logic Engine — supports nested AND/OR groups, circular dependency
 * detection, and non-destructive show/hide/require/readonly actions.
 */

function evaluateSingleCondition(rule, values = {}) {
  const val = values[rule.field];
  const target = rule.value;
  const op = String(rule.operator || "eq").toLowerCase();

  const isEmpty =
    val === undefined ||
    val === null ||
    val === "" ||
    (Array.isArray(val) && val.length === 0);

  switch (op) {
    case "is_empty":
    case "is_unknown":
      return isEmpty;
    case "is_not_empty":
    case "is_known":
      return !isEmpty;
    case "eq":
    case "equals":
      return String(val ?? "") === String(target ?? "");
    case "neq":
    case "not_equals":
      return String(val ?? "") !== String(target ?? "");
    case "contains":
      return String(val ?? "").toLowerCase().includes(String(target ?? "").toLowerCase());
    case "not_contains":
      return !String(val ?? "").toLowerCase().includes(String(target ?? "").toLowerCase());
    case "starts_with":
      return String(val ?? "").toLowerCase().startsWith(String(target ?? "").toLowerCase());
    case "ends_with":
      return String(val ?? "").toLowerCase().endsWith(String(target ?? "").toLowerCase());
    case "gt":
      return Number(val) > Number(target);
    case "gte":
      return Number(val) >= Number(target);
    case "lt":
      return Number(val) < Number(target);
    case "lte":
      return Number(val) <= Number(target);
    case "between": {
      const [lo, hi] = Array.isArray(target) ? target : [];
      return Number(val) >= Number(lo) && Number(val) <= Number(hi);
    }
    case "in":
      return Array.isArray(target) && target.map(String).includes(String(val));
    case "not_in":
      return Array.isArray(target) && !target.map(String).includes(String(val));
    case "contains_all":
      return (
        Array.isArray(val) &&
        Array.isArray(target) &&
        target.every((t) => val.map(String).includes(String(t)))
      );
    case "before":
      return Boolean(val) && new Date(val) < new Date(target);
    case "after":
      return Boolean(val) && new Date(val) > new Date(target);
    default:
      return false;
  }
}

export function evaluateConditionGroup(group, values = {}) {
  if (!group || typeof group !== "object") return false;
  if (group.field && group.operator) return evaluateSingleCondition(group, values);

  const combinator = String(group.combinator || "AND").toUpperCase();
  const list = Array.isArray(group.rules) ? group.rules : [];
  if (list.length === 0) return false;

  if (combinator === "OR") return list.some((r) => evaluateConditionGroup(r, values));
  return list.every((r) => evaluateConditionGroup(r, values));
}

export function detectCircularConditionDependencies(rules = []) {
  const graph = new Map();
  const collectFields = (node, acc) => {
    if (!node || typeof node !== "object") return;
    if (node.field) acc.add(node.field);
    if (Array.isArray(node.rules)) node.rules.forEach((r) => collectFields(r, acc));
  };

  for (const rule of rules) {
    if (!rule.isActive) continue;
    const sources = new Set();
    collectFields(rule.conditions, sources);
    for (const action of [...(rule.actions || []), ...(rule.elseActions || [])]) {
      if (!action?.targetField) continue;
      for (const src of sources) {
        if (!graph.has(action.targetField)) graph.set(action.targetField, new Set());
        graph.get(action.targetField).add(src);
      }
    }
  }

  const visiting = new Set();
  const visited = new Set();
  const dfs = (node) => {
    if (visiting.has(node)) return true;
    if (visited.has(node)) return false;
    visiting.add(node);
    for (const nxt of graph.get(node) || []) {
      if (dfs(nxt)) return true;
    }
    visiting.delete(node);
    visited.add(node);
    return false;
  };

  for (const node of graph.keys()) {
    if (dfs(node)) return { hasCycle: true, field: node };
  }
  return { hasCycle: false };
}

export function evaluateConditions(rules = [], values = {}) {
  const result = {
    hiddenFields: new Set(),
    shownFields: new Set(),
    requiredFields: new Set(),
    optionalFields: new Set(),
    readonlyFields: new Set(),
    messages: [],
    errors: [],
  };

  const sorted = [...rules].filter((r) => r.isActive).sort((a, b) => (a.priority || 0) - (b.priority || 0));

  for (const rule of sorted) {
    const matched = evaluateConditionGroup(rule.conditions, values);
    const actions = matched ? rule.actions || [] : rule.elseActions || [];
    for (const act of actions) {
      if (!act?.type) continue;
      if (act.type === "hide" && act.targetField) result.hiddenFields.add(act.targetField);
      if (act.type === "show" && act.targetField) result.shownFields.add(act.targetField);
      if (act.type === "require" && act.targetField) result.requiredFields.add(act.targetField);
      if (act.type === "optional" && act.targetField) result.optionalFields.add(act.targetField);
      if (act.type === "readonly" && act.targetField) result.readonlyFields.add(act.targetField);
      if (act.type === "message" && act.value) result.messages.push(String(act.value));
      if (act.type === "error" && act.value) result.errors.push({ field: act.targetField || "", message: String(act.value) });
    }
  }

  return {
    hiddenFields: Array.from(result.hiddenFields),
    shownFields: Array.from(result.shownFields),
    requiredFields: Array.from(result.requiredFields),
    optionalFields: Array.from(result.optionalFields),
    readonlyFields: Array.from(result.readonlyFields),
    messages: result.messages,
    errors: result.errors,
  };
}
