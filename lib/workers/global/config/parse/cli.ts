import type {
  FlagBuilder,
  FlagConfig,
  ParseContext,
  RenderContext,
} from '@kjanat/dreamcli';
import {
  arg,
  cli,
  command,
  flag,
  osc8,
  plugin,
  resolveRenderContext,
} from '@kjanat/dreamcli';
import { ExitError, createAdapter } from '@kjanat/dreamcli/runtime';
import { isArray, isPlainObject, isString } from '@sindresorhus/is';
import { flatDependencyDashboardOptions } from '../../../../config/migrations/custom/dependency-dashboard-migration.ts';
import { getOptions } from '../../../../config/options/index.ts';
import type { AllConfig, RenovateOptions } from '../../../../config/types.ts';
import { pkg } from '../../../../expose.ts';
import { logger } from '../../../../logger/index.ts';
import { coerceObject } from '../../../../util/object.ts';
import { regEx } from '../../../../util/regex.ts';
import {
  decodeConfigString,
  parseConfigList,
  parseConfigObject,
} from './coersions.ts';
import type { ParseConfigOptions } from './types.ts';

export function getCliName(option: ParseConfigOptions): string {
  if (option.cli === false) {
    return '';
  }
  const nameWithHyphens = option.name.replace(
    regEx(/(?<upper>[A-Z])/g),
    '-$<upper>',
  );
  return `--${nameWithHyphens.toLowerCase()}`;
}

const options = getOptions().filter((option) => option.cli !== false);
const legacyOptions = Object.entries(flatDependencyDashboardOptions).map(
  ([name, { type }]) => ({ name, type, description: '' }),
);
const cliOptions = new Map(
  [...options, ...legacyOptions].map((option) => [getCliName(option), option]),
);
interface LegacyCliValueReplacement {
  readonly value: string | null;
  readonly warning?: string;
}

const legacyCliValueReplacements: Readonly<
  Partial<Record<string, Readonly<Record<string, LegacyCliValueReplacement>>>>
> = {
  dryRun: {
    true: {
      value: 'full',
      warning: 'cli config dryRun property has been changed to full',
    },
    false: {
      value: null,
      warning: 'cli config dryRun property has been changed to null',
    },
    null: { value: null },
  },
  requireConfig: {
    true: {
      value: 'required',
      warning: 'cli config requireConfig property has been changed to required',
    },
    false: {
      value: 'optional',
      warning: 'cli config requireConfig property has been changed to optional',
    },
  },
};

function optionFlag(
  {
    name,
    type,
    allowedValues,
    suggestedValues,
  }: Pick<
    RenovateOptions,
    'name' | 'type' | 'allowedValues' | 'suggestedValues'
  >,
  acceptsDashLedSeparateValue: boolean,
): FlagBuilder<FlagConfig> {
  switch (type) {
    case 'boolean':
      return flag.boolean({ separateValue: true });
    case 'integer': {
      const builder = flag.number({ int: true });
      return acceptsDashLedSeparateValue
        ? builder.allowHyphenValues()
        : builder;
    }
    case 'string': {
      if (allowedValues?.length) {
        const [firstAcceptedValue, ...otherAcceptedValues] = [
          ...allowedValues,
          ...Object.keys(coerceObject(legacyCliValueReplacements[name])),
        ];
        return flag
          .enum([firstAcceptedValue, ...otherAcceptedValues])
          .complete(allowedValues);
      }
      const builder = flag.string().standard({
        '~standard': {
          version: 1,
          vendor: 'renovate',
          validate: (value) =>
            isString(value)
              ? { value: decodeConfigString(value) }
              : { issues: [{ message: 'Expected a string' }] },
        },
      });
      const hyphenAware = acceptsDashLedSeparateValue
        ? builder.allowHyphenValues()
        : builder;
      return suggestedValues
        ? hyphenAware.complete(suggestedValues)
        : hyphenAware;
    }
    case 'array': {
      const builder = flag.custom((value) => {
        if (!isString(value)) {
          throw new Error('Expected a list of values');
        }
        return parseConfigList(value);
      });
      return acceptsDashLedSeparateValue
        ? builder.allowHyphenValues()
        : builder;
    }
    case 'object': {
      const builder = flag.custom((value) => {
        if (!isString(value)) {
          throw new Error('Expected a valid object value');
        }
        try {
          return parseConfigObject(value);
        } catch {
          throw new Error('Expected a valid object value');
        }
      });
      return acceptsDashLedSeparateValue
        ? builder.allowHyphenValues()
        : builder;
    }
  }
}

function styleDescription(description: string, render?: RenderContext): string {
  return description.replace(
    regEx(
      /\[(?<label>[^\]]+)\]\((?<url>https?:\/\/[^)]+)\)|`(?<code>[^`\r\n]+)`/g,
    ),
    (match, label: string, url: string, code: string) => {
      if (code !== undefined) {
        return render?.color.isColorSupported
          ? render.color.yellow(code)
          : match;
      }
      const styled = render?.color.underline(render.color.cyan(label)) ?? label;
      return render?.isHyperlinkSupported ? osc8(url, styled) : styled;
    },
  );
}

const legacyArgv = plugin(
  {
    transformArgv: ({ argv }) => {
      const separator = argv.indexOf('--');
      const options = separator === -1 ? argv : argv.slice(0, separator);
      const rest = separator === -1 ? [] : argv.slice(separator);
      return {
        argv: [...emptyBooleanValuesAsTrue(migrateArgs(options)), ...rest],
      };
    },
  },
  'renovate-legacy-argv',
);

function emptyBooleanValuesAsTrue(argv: readonly string[]): string[] {
  const output: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (
      token.endsWith('=') &&
      cliOptions.get(token.slice(0, -1))?.type === 'boolean'
    ) {
      output.push(`${token}true`);
      continue;
    }
    if (cliOptions.get(token)?.type === 'boolean' && argv[i + 1] === '') {
      output.push(`${token}=true`);
      i++;
      continue;
    }
    output.push(token);
  }
  return output;
}

function createProgram(
  onConfig: (config: AllConfig) => void | number | Promise<number>,
  render?: RenderContext,
): ReturnType<typeof cli> {
  const flags = Object.fromEntries(
    [...cliOptions].map(([spelling, option]) => [
      spelling.slice(2),
      optionFlag(option, migrateArgs([spelling])[0] === spelling)
        .describe(styleDescription(option.description, render))
        .sensitive(),
    ]),
  );
  const run = command('renovate')
    .arg('repositories', arg.string().variadic().default([]))
    .example(
      'singapore/lint-condo singapore/package-test',
      'Process two repositories',
    )
    .example(
      '--labels=renovate,dependency --ignore-unstable=false singapore/lint-condo',
      'Set configuration from the command line',
    )
    .flags(flags)
    .action(async ({ flags, args, parse, out }) => {
      const code = await onConfig(
        resolveCliConfig(cliFlags(flags, parse), args.repositories),
      );
      if (code !== undefined) {
        out.setExitCode(code);
      }
    });
  return cli('renovate')
    .builtins({ json: 'off', quiet: 'off' })
    .manifest(pkg)
    .version(pkg.version, { alias: 'v' })
    .links()
    .plugin(legacyArgv)
    .default(run)
    .completions({ rootMode: 'surface' });
}

function cliFlags(
  flags: Readonly<Record<string, unknown>>,
  parse: ParseContext,
): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  for (const [spelling, { name }] of cliOptions) {
    const key = spelling.slice(2);
    if (parse.flag(key).present) {
      config[name] = flags[key];
    }
  }
  return config;
}

/**
 * Massage migrated configuration keys.
 * This runs before parsing so that
 * deprecated/bare flags like `--dry-run` (no value) are rewritten
 * before the parser consumes them.
 */
function migrateArgs(input: readonly string[]): string[] {
  return input
    .map((a) =>
      a
        .replace(
          '--allow-post-upgrade-command-templating',
          '--allow-command-templating',
        )
        .replace('--allowed-post-upgrade-commands', '--allowed-commands')
        .replace('--endpoints=', '--host-rules=')
        .replace('--expose-env=true', '--trust-level=high')
        .replace('--expose-env', '--trust-level=high')
        .replace('--renovate-fork', '--include-forks')
        .replace('"platform":"', '"hostType":"')
        .replace('"endpoint":"', '"matchHost":"')
        .replace('"host":"', '"matchHost":"')
        .replace('--azure-auto-complete', '--platform-automerge') // migrate: azureAutoComplete
        .replace('--git-lab-automerge', '--platform-automerge') // migrate: gitLabAutomerge
        .replace(regEx(/^--dry-run$/), '--dry-run=true')
        .replace(regEx(/^--require-config$/), '--require-config=true')
        .replace('--aliases', '--registry-aliases')
        .replace('--include-forks=true', '--fork-processing=enabled')
        .replace('--include-forks', '--fork-processing=enabled')
        .replace('--recreate-closed=false', '--recreate-when=auto')
        .replace('--recreate-closed=true', '--recreate-when=always')
        .replace('--recreate-closed', '--recreate-when=always')
        .replace(
          regEx(/^--dependency-dashboard(?:=true)?$/),
          '--dependency-dashboard={"enabled":true}',
        )
        .replace(
          '--dependency-dashboard=false',
          '--dependency-dashboard={"enabled":false}',
        ),
    )
    .filter((a) => !a.startsWith('--git-fs'));
}

export async function runRenovateCli(
  run: (config: AllConfig) => Promise<number>,
  adapter = createAdapter(),
): Promise<number> {
  const render = resolveRenderContext(adapter.argv.slice(2), {
    env: adapter.env,
    isTTY: adapter.isTTY,
    builtins: { json: 'off', quiet: 'off' },
  });
  try {
    return await createProgram(run, render).run({
      adapter: {
        ...adapter,
        exit: (code) => {
          throw new ExitError(code);
        },
      },
    });
  } catch (err) {
    if (err instanceof ExitError) {
      return err.code;
    }
    throw err;
  }
}

export async function getConfig(input: string[]): Promise<AllConfig> {
  const result = await createProgram(() => undefined).inspect(input.slice(2));
  switch (result.kind) {
    case 'match': {
      const { repositories } = result.args;
      return resolveCliConfig(
        cliFlags(result.flags, result.parse),
        isArray(repositories, isString) ? repositories : [],
      );
    }
    case 'command-error':
    case 'dispatch-error':
      throw result.error;
    default:
      return {};
  }
}

function resolveCliConfig(
  opts: Record<string, unknown>,
  repositories: string[],
): AllConfig {
  const config: Record<string, unknown> = {};
  if (repositories?.length) {
    config.repositories = repositories;
  }

  for (const option of options) {
    if (option.cli !== false && opts[option.name] !== undefined) {
      const value = opts[option.name];
      const replacement = isString(value)
        ? legacyCliValueReplacements[option.name]?.[value]
        : undefined;
      if (replacement?.warning) {
        logger.warn(replacement.warning);
      }
      config[option.name] = replacement ? replacement.value : value;
    }
  }

  migrateDependencyDashboardFlags(opts, config);
  return config;
}

/**
 * Moves the flags of the flat Dependency Dashboard options into `dependencyDashboard`, where fields it already sets take precedence.
 *
 * e.g. --dependency-dashboard-footer=... -> --dependency-dashboard='{"footer":...}'
 */
function migrateDependencyDashboardFlags(
  opts: Record<string, unknown>,
  config: Record<string, unknown>,
): void {
  const migrated: Record<string, unknown> = {};
  const oldFlags: string[] = [];
  for (const [name, { field }] of Object.entries(
    flatDependencyDashboardOptions,
  )) {
    if (opts[name] !== undefined) {
      migrated[field] = opts[name];
      oldFlags.push(getCliName({ name }));
    }
  }
  if (!oldFlags.length) {
    return;
  }

  const existing = coerceObject(config.dependencyDashboard);
  if (!isPlainObject(existing)) {
    logger.warn(
      { oldFlags },
      'Could not migrate cli config into --dependency-dashboard, as it is not an object',
    );
    return;
  }
  config.dependencyDashboard = { ...migrated, ...existing };
  logger.warn(
    { oldFlags },
    'cli config has been migrated into --dependency-dashboard',
  );
}
