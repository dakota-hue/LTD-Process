function showMatch(show, values) {
  if (!show) return true;
  return Object.entries(show).every(([key, expected]) => String(values[key] ?? "") === String(expected));
}

export function evaluateForm(config = {}, values = {}, files = []) {
  const missing = [];
  const fields = config.fields || [];
  for (const field of fields) {
    if (!showMatch(field.show, values)) continue;
    const value = values[field.key];
    if (field.type === "checks") {
      const checks = values.checks || {};
      for (const item of field.items || []) {
        if (!checks[item.key]) missing.push({ severity: "red", message: `${item.label} is still open on the ARV checklist.` });
      }
      continue;
    }
    if (field.type === "yesno") {
      if (value !== "yes" && value !== "no") {
        missing.push({ severity: "amber", message: field.label });
        continue;
      }
      if (field.blockIfNo && value === "no") {
        missing.push({ severity: "red", message: field.blockMessage || `${field.label} is No.` });
      }
      continue;
    }
    const required = field.require ? showMatch(field.require, values) : field.required !== false && field.type !== "textarea";
    if (!required) continue;
    if (field.type === "money" || field.type === "number") {
      if (!(Number(value) > 0)) missing.push({ severity: "amber", message: `Enter ${field.label.toLowerCase()}.` });
    } else if (!String(value ?? "").trim()) {
      missing.push({ severity: field.type === "file" ? "red" : "amber", message: `Enter ${field.label.toLowerCase()}.` });
    }
  }
  if (config.file?.require) {
    const real = (files || []).filter((file) => !file.placeholder);
    if (!real.length) {
      missing.push({ severity: "red", message: `Upload the ${config.file.label || "document"}.` });
    }
  }
  return { satisfied: missing.length === 0, missing, auto: false };
}

export function decorateFields(config = {}, values = {}) {
  return (config.fields || []).map((field) => ({
    ...field,
    value: field.type === "checks" ? values.checks || {} : values[field.key] ?? "",
    visible: showMatch(field.show, values),
  }));
}

export function blankGate(config = {}) {
  const values = {};
  for (const field of config.fields || []) {
    if (field.type === "checks") values.checks = {};
    else values[field.key] = "";
  }
  return values;
}
