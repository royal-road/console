import { COMMAND_GROUPS } from './command-groups';
import type {
  CommandMatch,
  CommandPaletteCommand,
  CommandPaletteCommandType,
  CommandPaletteGroup,
  CommandPaletteScope,
} from './types';

export const MAX_RESULTS_PER_GROUP = 8;
const MAX_SCOPED_RESULTS = MAX_RESULTS_PER_GROUP * COMMAND_GROUPS.length;

const GROUP_ORDER: CommandPaletteCommandType[] = COMMAND_GROUPS.map(({ type }) => type);

enum Rank {
  Title,
  Alias,
  TitlePrefix,
  WordStart,
  Substring,
  TermPrefix,
  Fuzzy,
}

type RankedMatch = {
  rank: Rank;
  match: CommandMatch;
};

const isWordChar = (char: string): boolean => /[\p{L}\p{N}]/u.test(char);

const wordStartIndex = (text: string, query: string, first: number): number => {
  let index = first;

  while (index > 0 && isWordChar(text[index - 1])) {
    index = text.indexOf(query, index + 1);
  }

  return index;
};

const fuzzyRanges = (title: string, query: string): CommandMatch['ranges'] | undefined => {
  const ranges: CommandMatch['ranges'] = [];
  let cursor = 0;

  for (const character of query) {
    const start = title.indexOf(character, cursor);
    if (start < 0) {
      return undefined;
    }

    const previous = ranges[ranges.length - 1];
    cursor = start + character.length;
    if (previous && start === previous[1]) {
      previous[1] = cursor;
    } else {
      ranges.push([start, cursor]);
    }
  }

  return ranges;
};

const getMatch = (command: CommandPaletteCommand, query: string): RankedMatch | undefined => {
  const title = command.title.toLowerCase();
  const literal = (rank: Rank, text = command.title, start = 0): RankedMatch => ({
    rank,
    match: { text, ranges: [[start, start + query.length]] },
  });

  if (title === query) {
    return literal(Rank.Title);
  }

  const exactAlias = command.aliases.find((alias) => alias.toLowerCase() === query);
  const first = title.indexOf(query);
  if (first >= 0) {
    // Prefer marking the visible title even when a kind or short name earned the rank.
    const word = wordStartIndex(title, query, first);
    const rank = word === 0 ? Rank.TitlePrefix : word > 0 ? Rank.WordStart : Rank.Substring;
    return literal(exactAlias ? Rank.Alias : rank, command.title, word >= 0 ? word : first);
  }

  if (exactAlias) {
    return literal(Rank.Alias, exactAlias);
  }

  const term = [...command.aliases, ...command.keywords].find((value) =>
    value.toLowerCase().startsWith(query),
  );
  if (term) {
    return literal(Rank.TermPrefix, term);
  }

  const ranges = fuzzyRanges(title, query);
  return ranges ? { rank: Rank.Fuzzy, match: { text: command.title, ranges } } : undefined;
};

const isActivePerspectivePage = (
  command: CommandPaletteCommand,
  activePerspective: string,
): boolean => command.type === 'page' && command.perspective === activePerspective;

export const searchCommands = (
  commands: CommandPaletteCommand[],
  query: string,
  activePerspective: string,
  recentCommands: CommandPaletteCommand[] = [],
  scope: CommandPaletteScope = 'all',
): CommandPaletteGroup[] => {
  const normalizedQuery = query.trim().toLowerCase();
  const inScope = (command: CommandPaletteCommand) => scope === 'all' || command.type === scope;

  if (!normalizedQuery) {
    const showPages = scope === 'all' || scope === 'page';
    const recent = recentCommands.filter(inScope);
    const recentIds = new Set(recent.map(({ id }) => id));
    const suggestions = commands.filter((command) => {
      const show = showPages
        ? isActivePerspectivePage(command, activePerspective)
        : inScope(command);
      return show && !recentIds.has(command.id);
    });
    const groups: CommandPaletteGroup[] = [
      { type: 'recent', commands: recent },
      showPages
        ? { type: 'page', commands: suggestions }
        : { type: scope, commands: suggestions.slice(0, MAX_SCOPED_RESULTS) },
    ];
    return groups.filter((group) => group.commands.length);
  }

  const ranked = commands
    .flatMap((command) => {
      const result = inScope(command) && getMatch(command, normalizedQuery);
      return result ? [{ command, ...result }] : [];
    })
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        GROUP_ORDER.indexOf(a.command.type) - GROUP_ORDER.indexOf(b.command.type) ||
        Number(isActivePerspectivePage(b.command, activePerspective)) -
          Number(isActivePerspectivePage(a.command, activePerspective)) ||
        a.command.title.length - b.command.title.length ||
        a.command.title.localeCompare(b.command.title),
    );

  const limit = scope === 'all' ? MAX_RESULTS_PER_GROUP : MAX_SCOPED_RESULTS;
  const groups = new Map<CommandPaletteCommandType, CommandPaletteGroup>();
  ranked.forEach(({ command, match }) => {
    const { type } = command;
    if (!groups.has(type)) {
      groups.set(type, { type, commands: [] });
    }
    const group = groups.get(type);
    if (group.commands.length < limit) {
      group.commands.push({ ...command, match });
    }
  });
  return [...groups.values()];
};
