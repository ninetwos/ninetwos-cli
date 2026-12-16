import { inputError } from './errors.js';

/**
 * Reasoning efforts are model-defined identifiers. The CLI must not pin the
 * small set it knows about (for example low/xhigh): a discovered model may
 * advertise none/minimal/xhigh/max, a future identifier, or no reasoning at
 * all. The model discovery projection is authoritative.
 *
 * The structural type keeps this module usable with SDK builds that predate
 * the discovery fields; the fields are read defensively at runtime.
 */
export const MAX_REASONING_EFFORT_CHARS = 64;
const REASONING_EFFORT_PATTERN = /^(?!default$)[a-z][a-z0-9_-]{0,63}$/;

export interface ReasoningDiscovery {
  id: string;
  reasoning_efforts?: unknown;
  capabilities?: unknown;
}

export function parseReasoningEffort(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim();
  if (!normalized) {
    throw inputError('--reasoning-effort must not be empty when supplied.');
  }
  if (
    normalized.length > MAX_REASONING_EFFORT_CHARS ||
    !REASONING_EFFORT_PATTERN.test(normalized)
  ) {
    throw inputError(
      '--reasoning-effort must be a model-defined lowercase identifier (letters, digits, underscore, or dash, maximum 64 characters; default is UI-only).',
      { value },
    );
  }
  return normalized;
}

function rawReasoningEfforts(model: ReasoningDiscovery): unknown {
  if (model.reasoning_efforts !== undefined) return model.reasoning_efforts;
  if (typeof model.capabilities !== 'object' || model.capabilities === null) return undefined;
  return (model.capabilities as { reasoning_efforts?: unknown }).reasoning_efforts;
}

/**
 * Return the model's advertised reasoning set, or null when the discovery
 * projection has no authoritative set. An empty array is authoritative:
 * the model accepts no reasoning-effort setting.
 */
export function advertisedReasoningEfforts(model: ReasoningDiscovery): string[] | null {
  const raw = rawReasoningEfforts(model);
  if (!Array.isArray(raw)) return null;
  const efforts: string[] = [];
  for (const value of raw) {
    if (typeof value !== 'string' || !value.trim() || value.length > MAX_REASONING_EFFORT_CHARS) {
      return null;
    }
    const normalized = value.trim();
    if (!REASONING_EFFORT_PATTERN.test(normalized)) return null;
    if (!efforts.includes(normalized)) efforts.push(normalized);
  }
  return efforts;
}

/**
 * Validate an explicitly requested reasoning effort against discovery.
 * Missing discovery metadata is never replaced with a universal fallback.
 */
export function resolveReasoningEffort(
  model: ReasoningDiscovery,
  requested: string | undefined,
): string | undefined {
  if (requested === undefined) return undefined;
  const supported = advertisedReasoningEfforts(model);
  if (supported === null) {
    throw inputError(
      `Model ${model.id} does not advertise a reasoning-effort capability set. ` +
        'Refusing to guess; choose a model whose discovery metadata lists reasoning_efforts.',
      { model: model.id },
    );
  }
  if (!supported.includes(requested)) {
    throw inputError(
      `Model ${model.id} does not support reasoning effort '${requested}'. ` +
        `Advertised values: ${supported.length > 0 ? supported.join(', ') : '(none)'}.`,
      { model: model.id, requested, supported },
    );
  }
  return requested;
}
