export function containsSecretValue(value){ return /\b(?:password|passwd|secret|token|api[_-]?key)\b\s*[:=]\s*\S+/iu.test(String(value ?? '')) }
