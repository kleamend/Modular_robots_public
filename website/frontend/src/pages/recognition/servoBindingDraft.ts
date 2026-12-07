const MAX_SERVO_ID = 253;

function parseServoId(text: string): number | undefined {
  if (!/^\d+$/.test(text)) return undefined;
  const id = Number(text);
  return id <= MAX_SERVO_ID ? id : undefined;
}

export function servoBindingDraft(
  moduleIds: readonly string[],
  savedBindings: Readonly<Record<string, number>>,
  draftValues: Readonly<Record<string, string>>,
  selectedModuleId?: string,
) {
  // 空字符串也是用户修改过的草稿。只有从未编辑过的位置才回读上次保存的 ID。
  const fieldValue = (id: string) => draftValues[id] ?? savedBindings[id]?.toString() ?? "";
  const entries: [string, number][] = [];
  const idUse = new Map<number, number>();
  for (const moduleId of moduleIds) {
    const value = parseServoId(fieldValue(moduleId));
    if (value === undefined) continue;
    entries.push([moduleId, value]);
    idUse.set(value, (idUse.get(value) ?? 0) + 1);
  }

  // 必须覆盖所有已确认的位置，且每个 ID 只出现一次。保存构型前再比对后端已经接收的绑定。
  const bindings = Object.fromEntries(entries);
  const complete = moduleIds.length > 0 && idUse.size === moduleIds.length;
  const saved = complete && moduleIds.every((id) => savedBindings[id] === bindings[id]);
  const selectedValue = selectedModuleId ? fieldValue(selectedModuleId) : "";
  const parsed = parseServoId(selectedValue);
  const bindingError = selectedValue && parsed === undefined
    ? "请输入 0–253 的整数。"
    : parsed !== undefined && (idUse.get(parsed) ?? 0) > 1
      ? "此 ID 已分配给另一个模块。" : "";
  return { bindings, complete, saved, selectedValue, bindingError };
}
