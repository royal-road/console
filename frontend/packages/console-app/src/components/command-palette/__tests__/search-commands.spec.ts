import { PodModel } from '@console/internal/models';
import { MAX_RESULTS_PER_GROUP, searchCommands } from '../search-commands';
import type { CommandPaletteCommand } from '../types';

type SearchTerms = {
  aliases?: string[];
  keywords?: string[];
};

const page = (
  title: string,
  perspective = 'admin',
  { aliases = [], keywords = [] }: SearchTerms = {},
): CommandPaletteCommand => ({
  type: 'page',
  id: `${perspective}-${title}`,
  title,
  aliases,
  keywords,
  perspective,
  href: `/${perspective}/${title}`,
});

const resource = (
  title: string,
  { aliases = [], keywords = [] }: SearchTerms = {},
): CommandPaletteCommand => ({
  type: 'resource',
  id: `resource-${title}`,
  title,
  aliases,
  keywords,
  model: PodModel,
  href: `/k8s/ns/default/${title}`,
});

const namespace = (name: string): CommandPaletteCommand => ({
  type: 'namespace',
  id: `namespace-${name}`,
  title: name,
  aliases: [],
  keywords: [],
  namespace: name,
});

const titlesByGroup = (commands: CommandPaletteCommand[], query: string) =>
  searchCommands(commands, query, 'admin').map((group) => ({
    type: group.type,
    titles: group.commands.map((command) => command.title),
  }));

describe('searchCommands', () => {
  it.each(['', '   '])(
    'should list only the active perspective pages in their original order for the query %j',
    (query) => {
      const commands = [
        page('Overview'),
        page('Topology', 'dev'),
        resource('Pods'),
        namespace('default'),
        page('Search'),
      ];

      expect(titlesByGroup(commands, query)).toEqual([
        { type: 'page', titles: ['Overview', 'Search'] },
      ]);
    },
  );

  it('should keep the full active sidebar in Pages until a search starts', () => {
    const overview = page('Overview');
    const topology = page('Topology', 'dev');
    const pages = Array.from({ length: MAX_RESULTS_PER_GROUP + 1 }, (_, index) =>
      page(`Page ${index}`, 'dev'),
    );
    const commands = [overview, topology, ...pages];

    expect(searchCommands(commands, '', 'dev', [topology], 'page')).toEqual([
      { type: 'recent', commands: [topology] },
      { type: 'page', commands: pages },
    ]);
    expect(searchCommands(commands, 'overview', 'dev', [], 'page')[0].commands[0]).toMatchObject(
      overview,
    );
  });

  it('should rank exact title, exact alias, prefix, word-start, substring, alias or keyword prefix and fuzzy matches in that order', () => {
    const commands = [
      page('Public overview dashboard'),
      page('Workloads', 'admin', { keywords: ['pods'] }),
      page('Replica units', 'admin', { aliases: ['pods'] }),
      page('Hostpods'),
      page('Edit pod'),
      page('Pod security'),
      page('Running units', 'admin', { aliases: ['Pod'] }),
      page('Pod'),
    ];

    expect(titlesByGroup(commands, 'pod')).toEqual([
      {
        type: 'page',
        titles: [
          'Pod',
          'Running units',
          'Pod security',
          'Edit pod',
          'Hostpods',
          'Workloads',
          'Replica units',
          'Public overview dashboard',
        ],
      },
    ]);
  });

  it.each`
    query              | expected
    ${'pod'}           | ${'Pods'}
    ${'svc'}           | ${'Services'}
    ${'cephblockpool'} | ${'CephBlockPools'}
  `('should list $expected first when $query is its kind or short name', ({ query, expected }) => {
    const commands = [
      page('PodDisruptionBudgets', 'admin', {
        aliases: ['PodDisruptionBudget', 'pdb'],
        keywords: ['Workloads', 'poddisruptionbudgets', 'policy'],
      }),
      page('Pods', 'admin', { aliases: ['Pod', 'po'], keywords: ['Workloads', 'pods'] }),
      resource('ServiceBindings', {
        aliases: ['ServiceBinding', 'svcb'],
        keywords: ['servicebindings', 'binding.example.com'],
      }),
      resource('Services', { aliases: ['Service', 'svc'], keywords: ['services'] }),
      resource('CephBlockPoolRadosNamespaces', {
        aliases: ['CephBlockPoolRadosNamespace'],
        keywords: ['cephblockpoolradosnamespaces', 'ceph.rook.io'],
      }),
      resource('CephBlockPools', {
        aliases: ['CephBlockPool'],
        keywords: ['cephblockpools', 'ceph.rook.io'],
      }),
    ];

    expect(searchCommands(commands, query, 'admin')[0].commands[0].title).toBe(expected);
  });

  it('should not rank a command above an exact kind or short name match because its API group matches', () => {
    const commands = [
      resource('DaemonSets', { aliases: ['DaemonSet', 'ds'], keywords: ['daemonsets', 'apps'] }),
      resource('Applications', {
        aliases: ['Application', 'app', 'apps'],
        keywords: ['applications', 'argoproj.io'],
      }),
    ];

    expect(titlesByGroup(commands, 'apps')).toEqual([
      { type: 'resource', titles: ['Applications', 'DaemonSets'] },
    ]);
  });

  it('should match case-insensitively and drop commands that do not match', () => {
    const commands = [page('Nodes'), resource('Pods'), namespace('kube-system')];

    expect(titlesByGroup(commands, 'PODS')).toEqual([{ type: 'resource', titles: ['Pods'] }]);
  });

  it('should sort equally ranked active perspective pages first, then shorter titles, then by title', () => {
    const commands = [page('Builds', 'dev'), page('Build configs'), page('Buildx'), page('Builds')];

    expect(
      searchCommands(commands, 'build', 'admin')[0].commands.map(
        (command) => command.type === 'page' && `${command.perspective}:${command.title}`,
      ),
    ).toEqual(['admin:Builds', 'admin:Buildx', 'admin:Build configs', 'dev:Builds']);
  });

  it('should put the group with the best match first', () => {
    const commands = [
      page('Deployments', 'admin', { aliases: ['Deployment', 'deploy'] }),
      resource('Endpoints', { aliases: ['Endpoints', 'ep'] }),
    ];

    expect(titlesByGroup(commands, 'ep')).toEqual([
      { type: 'resource', titles: ['Endpoints'] },
      { type: 'page', titles: ['Deployments'] },
    ]);
  });

  it('should order groups with equally good matches as pages, resource types, then namespaces', () => {
    const commands = [namespace('pods'), resource('Pods'), page('Pods')];

    expect(titlesByGroup(commands, 'pods').map((group) => group.type)).toEqual([
      'page',
      'resource',
      'namespace',
    ]);
  });

  it('should let a single scope use the combined result limit of all three groups', () => {
    const commands = Array.from({ length: 30 }, (_, index) => namespace(`team-${index}`));

    expect(searchCommands(commands, 'team', 'admin')[0].commands).toHaveLength(8);
    expect(searchCommands(commands, 'team', 'admin', [], 'namespace')[0].commands).toHaveLength(24);
    expect(searchCommands(commands, '', 'admin', [], 'namespace')[0].commands).toHaveLength(24);
  });

  it('should keep recent visits and suggestions in the chosen scope without duplicates', () => {
    const monitor = resource('PodMonitors');
    const checks = resource('PodHealthChecks');
    const team = namespace('pod-team');
    const commands = [team, page('Pods'), monitor, checks];

    expect(searchCommands(commands, ' ', 'admin', [team, monitor], 'resource')).toEqual([
      { type: 'recent', commands: [monitor] },
      { type: 'resource', commands: [checks] },
    ]);
  });

  it('should rank an exact acronym above a full group of prefix matches', () => {
    const commands = [
      ...Array.from({ length: MAX_RESULTS_PER_GROUP }, (_, i) => resource(`PM${i}`)),
      resource('PodMonitors', { aliases: ['PM'] }),
    ];

    const [group] = searchCommands(commands, 'pm', 'admin');
    expect(group.commands[0]).toMatchObject({
      title: 'PodMonitors',
      match: { text: 'PM', ranges: [[0, 2]] },
    });
  });

  it('should put visits first without duplicating pages or changing the search order', () => {
    const overview = page('Overview');
    const search = page('Search');
    const projects = resource('Projects');
    const team = namespace('team');
    const commands = [overview, search, projects, team];
    const recent = [team, search, projects];

    expect(searchCommands(commands, '  ', 'admin', recent)).toEqual([
      { type: 'recent', commands: recent },
      { type: 'page', commands: [overview] },
    ]);
    expect(searchCommands(commands, 'proj', 'admin', recent)).toEqual([
      { type: 'resource', commands: [expect.objectContaining({ title: 'Projects' })] },
    ]);
  });

  it.each([
    { query: ' poD ', title: 'Pods', text: 'Pods', ranges: [[0, 3]] },
    { query: 'pod', title: 'Tripod Pod', text: 'Tripod Pod', ranges: [[7, 10]] },
    { query: 'sVc', title: 'Services', text: 'svc', ranges: [[0, 3]] },
    { query: 'net', title: 'Services', text: 'Networking', ranges: [[0, 3]] },
    {
      query: 'pds',
      title: 'Pods',
      text: 'Pods',
      ranges: [
        [0, 1],
        [2, 4],
      ],
    },
    { query: '[a]', title: 'Jobs [A]', text: 'Jobs [A]', ranges: [[5, 8]] },
  ])(
    'should highlight the matching text for "$query" in $title',
    ({ query, title, text, ranges }) => {
      const command = page(title, 'admin', {
        aliases: ['Pod', 'svc'],
        keywords: ['Networking'],
      });
      const [group] = searchCommands([command], query, 'admin');

      expect(group.commands[0].match).toEqual({ text, ranges });
    },
  );
});
