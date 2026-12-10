import { createHash } from 'node:crypto';

/**
 * Recursively resolves nested Spintax blocks like `{Hi|Hello|{Hey|Hey there}}`
 * from innermost braces outward so every generated email is uniquely phrased.
 */
export function resolveSpintax(
  template: string,
  randomFn: () => number = Math.random,
): string {
  let result = template;
  const hasSpintaxRegex = /\{[^{}]*\|[^{}]*\}/;

  while (hasSpintaxRegex.test(result)) {
    result = result.replace(/\{([^{}]+)\}/g, (match, group: string) => {
      if (!group.includes('|')) {
        return match;
      }
      const choices = group.split('|');
      const idx = Math.min(choices.length - 1, Math.floor(randomFn() * choices.length));
      return choices[idx];
    });
  }

  return result;
}

export function interpolateVariables(
  template: string,
  variables: Record<string, string | undefined>,
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    return variables[key] ?? '';
  });
}

export function renderTemplate(
  template: string,
  variables: Record<string, string | undefined>,
  randomFn: () => number = Math.random,
): string {
  // Protect {{varName}} placeholders specifically (without touching nested Spintax `}}`),
  // so variable values containing `{a|b}` are never spun.
  const escaped = template.replace(
    /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,
    '\u0000VAR:$1\u0000',
  );
  const spun = resolveSpintax(escaped, randomFn);
  const restored = spun.replace(/\u0000VAR:([a-zA-Z0-9_]+)\u0000/g, '{{$1}}');
  return interpolateVariables(restored, variables);
}

export function hashRenderedContent(subject: string, body: string): string {
  return createHash('sha256').update(`${subject}\n---\n${body}`).digest('hex');
}
