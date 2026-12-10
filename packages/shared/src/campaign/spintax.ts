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
  const innermostRegex = /\{([^{}]+)\}/g;

  while (innermostRegex.test(result)) {
    result = result.replace(innermostRegex, (match, group: string) => {
      // Do not treat {{variable}} placeholders as Spintax
      if (!group.includes('|')) {
        return match;
      }
      const choices = group.split('|');
      const idx = Math.min(choices.length - 1, Math.floor(randomFn() * choices.length));
      return choices[idx];
    });
    // Prevent infinite loop when only {{var}} remains
    if (!/\{[^{}]*\|[^{}]*\}/.test(result)) {
      break;
    }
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
  const withVars = interpolateVariables(template, variables);
  return resolveSpintax(withVars, randomFn);
}

export function hashRenderedContent(subject: string, body: string): string {
  return createHash('sha256').update(`${subject}\n---\n${body}`).digest('hex');
}
