import type { FC } from 'react';
import {
  Drawer,
  DrawerContent,
  DrawerPanelContent,
  Modal,
  ModalBody,
  TextInput,
} from '@patternfly/react-core';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Map as ImmutableMap } from 'immutable';
import { Link, useLocation } from 'react-router';
import {
  beginImpersonate,
  endImpersonate,
  setUser,
} from '@console/dynamic-plugin-sdk/src/app/core/actions/core';
import type {
  HrefNavItem,
  NavExtension,
  NavSection,
  ResourceClusterNavItem,
} from '@console/dynamic-plugin-sdk/src/extensions/navigation';
import type { Perspective } from '@console/dynamic-plugin-sdk/src/extensions/perspectives';
import useActivePerspective from '@console/dynamic-plugin-sdk/src/perspective/useActivePerspective';
import type { LoadedExtension } from '@console/dynamic-plugin-sdk/src/types';
import { useK8sWatchResource } from '@console/dynamic-plugin-sdk/src/utils/k8s/hooks/useK8sWatchResource';
import { NamespaceBar } from '@console/internal/components/namespace-bar';
import { EventModel, NodeModel, PodModel } from '@console/internal/models';
import { useExtensions } from '@console/plugin-sdk/src/api/useExtensions';
import { ALL_NAMESPACES_KEY } from '@console/shared/src/constants/common';
import { useActiveNamespace } from '@console/shared/src/hooks/useActiveNamespace';
import { usePerspectives } from '@console/shared/src/hooks/usePerspectives';
import { renderWithProviders } from '@console/shared/src/test-utils/unit-test-utils';
import { CommandPalette } from '../CommandPalette';

jest.mock('@console/dynamic-plugin-sdk/src/perspective/useActivePerspective', () => ({
  __esModule: true,
  default: jest.fn(),
}));

jest.mock('@console/dynamic-plugin-sdk/src/utils/k8s/hooks/useK8sWatchResource', () => ({
  useK8sWatchResource: jest.fn(),
}));

jest.mock('@console/plugin-sdk/src/api/useExtensions', () => ({
  useExtensions: jest.fn(),
}));

jest.mock('@console/shared/src/hooks/useActiveNamespace', () => ({
  useActiveNamespace: jest.fn(),
}));

jest.mock('@console/shared/src/hooks/usePerspectives', () => ({
  usePerspectives: jest.fn(),
}));

const WINDOWS_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';

const perspective = (
  id: string,
  name: string,
  isDefault = false,
): LoadedExtension<Perspective> => ({
  type: 'console.perspective',
  properties: {
    id,
    name,
    icon: null,
    default: isDefault,
    landingPageURL: () => Promise.resolve(() => '/'),
    importRedirectURL: () => Promise.resolve(() => '/'),
  },
  uid: `perspective-${id}`,
  pluginName: 'test-plugin',
});

const loaded = <E extends NavExtension>(extension: E): LoadedExtension<NavExtension> => ({
  ...extension,
  uid: `uid-${extension.properties.id}`,
  pluginName: 'test-plugin',
});

const navExtensions = [
  loaded<NavSection>({
    type: 'console.navigation/section',
    properties: { id: 'home', name: 'Home' },
  }),
  loaded<HrefNavItem>({
    type: 'console.navigation/href',
    properties: { id: 'search', name: 'Search', section: 'home', href: '/search' },
  }),
  loaded<HrefNavItem>({
    type: 'console.navigation/href',
    properties: { id: 'events', name: 'Events', section: 'home', href: '/events' },
  }),
  loaded<HrefNavItem>({
    type: 'console.navigation/href',
    properties: { id: 'topology', name: 'Topology', perspective: 'dev', href: '/topology' },
  }),
];

const nodesPage = (section: string) =>
  loaded<ResourceClusterNavItem>({
    type: 'console.navigation/resource-cluster',
    properties: {
      id: 'nodes',
      section,
      model: { group: 'core', version: 'v1', kind: 'Node' },
    },
  });

const resourceState = {
  k8s: ImmutableMap({
    RESOURCES: ImmutableMap({
      models: ImmutableMap({ Event: EventModel, Node: NodeModel, Pod: PodModel }),
    }),
  }),
};

const LocationDisplay: FC = () => {
  const location = useLocation();

  return <p data-test="location">{location.pathname}</p>;
};

const renderCommandPalette = () =>
  renderWithProviders(
    <>
      <CommandPalette />
      <div className="xterm">
        <textarea aria-label="Terminal input" />
      </div>
      <LocationDisplay />
    </>,
  );

const openWithShortcut = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.keyboard('{Control>}k{/Control}');

  return screen.findByRole('dialog', { name: 'Search' });
};

describe('CommandPalette', () => {
  const { scrollIntoView } = Element.prototype;

  beforeAll(() => {
    Element.prototype.scrollIntoView = jest.fn();
  });

  afterAll(() => {
    Element.prototype.scrollIntoView = scrollIntoView;
  });

  beforeEach(() => {
    jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(WINDOWS_USER_AGENT);
    (useActivePerspective as jest.Mock).mockReturnValue(['admin', jest.fn()]);
    (useActiveNamespace as jest.Mock).mockReturnValue(['default', jest.fn()]);
    (usePerspectives as jest.Mock).mockReturnValue([
      perspective('admin', 'Administrator', true),
      perspective('dev', 'Developer'),
    ]);
    (useExtensions as jest.Mock).mockReturnValue(navExtensions);
    (useK8sWatchResource as jest.Mock).mockReturnValue([
      [{ metadata: { name: 'kube-system' } }],
      true,
      null,
    ]);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    sessionStorage.clear();
  });

  it('should mount the dialog while handling the shortcut key press', () => {
    renderCommandPalette();

    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });

    expect(screen.getByRole('dialog', { name: 'Search' })).toBeVisible();
  });

  it('should reopen with the shortcut when a page key handler cancels K', async () => {
    const user = userEvent.setup();
    renderCommandPalette();
    // Like Topology's list view: a window handler that takes K as "select previous".
    const cancelK = (event: KeyboardEvent) => event.key === 'k' && event.preventDefault();
    window.addEventListener('keydown', cancelK);

    try {
      await openWithShortcut(user);
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

      await openWithShortcut(user);

      expect(screen.getByRole('dialog', { name: 'Search' })).toBeVisible();
    } finally {
      window.removeEventListener('keydown', cancelK);
    }
  });

  it('should open with Ctrl+K and list the active perspective pages', async () => {
    const user = userEvent.setup();
    renderCommandPalette();

    await openWithShortcut(user);

    expect(
      screen.getByRole('combobox', { name: 'Search pages, resource types, and namespaces' }),
    ).toHaveFocus();
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'SearchHome',
      'EventsHome',
    ]);
  });

  it('should return focus to the masthead button after opening it there', async () => {
    const user = userEvent.setup();
    renderCommandPalette();

    const opener = screen.getByRole('button', { name: 'Search' });
    await user.click(opener);

    expect(await screen.findByRole('dialog', { name: 'Search' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('should filter the results as the user types', async () => {
    const user = userEvent.setup();
    renderCommandPalette();
    await openWithShortcut(user);

    await user.keyboard('top');

    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'TopologyDeveloper perspective',
    ]);
  });

  it('should put previous visits in order, including visits made outside the palette', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <>
        <CommandPalette />
        <Link to="/search">Find</Link>
        <Link to="/events?sort=time">Event list</Link>
        <Link to="/other">Other page</Link>
        <LocationDisplay />
      </>,
    );
    const events = screen.getByRole('link', { name: 'Event list' });
    await user.click(events);
    await user.click(screen.getByRole('link', { name: 'Find' }));
    await user.click(events);
    await user.click(screen.getByRole('link', { name: 'Other page' }));
    await openWithShortcut(user);

    const recent = screen.getByRole('group', { name: 'Recently visited' });
    const options = within(recent).getAllByRole('option');
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveAccessibleName('Events, Page, Home');
    expect(options[1]).toHaveAccessibleName('Search, Page, Home');
    expect(screen.queryByRole('group', { name: 'Pages' })).not.toBeInTheDocument();

    await user.keyboard('{Enter}');
    expect(screen.getByTestId('location')).toHaveTextContent('/events');
    await openWithShortcut(user);
    expect(screen.getByRole('option', { selected: true })).toHaveAccessibleName(
      'Search, Page, Home',
    );
    await user.keyboard('ev');
    expect(screen.queryByRole('group', { name: 'Recently visited' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { selected: true })).toHaveAccessibleName('Events, Home');
  });

  it('should keep visits across reloads and drop pages that are no longer available', async () => {
    const user = userEvent.setup();
    const { unmount } = renderCommandPalette();
    await openWithShortcut(user);
    await user.keyboard('search{Enter}');
    await openWithShortcut(user);
    await user.keyboard('events{Enter}');
    unmount();

    (useExtensions as jest.Mock).mockReturnValue(
      navExtensions
        .filter((extension) => extension.properties.id !== 'events')
        .map((extension) => ({ ...extension, uid: `new-${extension.uid}` })),
    );
    renderCommandPalette();
    await openWithShortcut(user);

    const recent = screen.getByRole('group', { name: 'Recently visited' });
    expect(within(recent).getByRole('option')).toHaveAccessibleName('Search, Page, Home');
    expect(screen.queryByRole('option', { name: /Events/ })).not.toBeInTheDocument();
  });

  it.each(['core~v1~Node', 'nodes'])(
    'should reopen the resource list after visiting a %s detail page',
    async (resource) => {
      const user = userEvent.setup();
      renderWithProviders(
        <>
          <CommandPalette />
          <Link to={`/k8s/cluster/${resource}/worker-1`}>Worker</Link>
          <LocationDisplay />
        </>,
        { initialState: resourceState },
      );
      await user.click(screen.getByRole('link', { name: 'Worker' }));
      await openWithShortcut(user);

      const recent = screen.getByRole('group', { name: 'Recently visited' });
      const node = within(recent).getByRole('option', { selected: true, name: /^Nodes/ });
      expect(within(node).getByText('N')).toBeVisible();
      await user.keyboard('{Enter}');
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/k8s\/cluster\/core~v1~Node$/);
    },
  );

  it.each([
    ['/k8s/cluster/nodes', 'default'],
    ['/k8s/cluster/nodes/', 'default'],
    ['/k8s/ns/default/pods', 'default'],
    ['/k8s/all-namespaces/pods', ALL_NAMESPACES_KEY],
  ])('should leave the open list at %s out of the recent visits', async (path, namespace) => {
    const user = userEvent.setup();
    (useActiveNamespace as jest.Mock).mockReturnValue([namespace, jest.fn()]);
    renderWithProviders(
      <>
        <CommandPalette />
        <Link to="/search">Find</Link>
        <Link to={path}>List</Link>
      </>,
      { initialState: resourceState },
    );
    await user.click(screen.getByRole('link', { name: 'Find' }));
    await user.click(screen.getByRole('link', { name: 'List' }));
    await openWithShortcut(user);

    const recent = screen.getByRole('group', { name: 'Recently visited' });
    expect(within(recent).getByRole('option')).toHaveAccessibleName('Search, Page, Home');
  });

  it.each(['/k8s/ns/default/pods/web-0', '/k8s/ns/kube-system/pods'])(
    'should offer the pods in the active namespace while %s is open',
    async (path) => {
      const user = userEvent.setup();
      renderWithProviders(
        <>
          <CommandPalette />
          <Link to={path}>Pods</Link>
          <LocationDisplay />
        </>,
        { initialState: resourceState },
      );
      await user.click(screen.getByRole('link', { name: 'Pods' }));
      await openWithShortcut(user);

      const recent = screen.getByRole('group', { name: 'Recently visited' });
      expect(within(recent).getByRole('option', { selected: true, name: /^Pods/ })).toBeVisible();
      await user.keyboard('{Enter}');
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/k8s\/ns\/default\/core~v1~Pod$/);
    },
  );

  it('should keep the Events resource list distinct from the event stream', async () => {
    const user = userEvent.setup();
    (useExtensions as jest.Mock).mockReturnValue([
      loaded<HrefNavItem>({
        type: 'console.navigation/href',
        properties: { id: 'events', name: 'Events', href: '/events', prefixNamespaced: true },
      }),
    ]);
    renderWithProviders(
      <>
        <CommandPalette />
        <Link to="/k8s/ns/default/core~v1~Event">Resource list</Link>
        <Link to="/k8s/ns/default/events">Event stream</Link>
      </>,
      { initialState: resourceState },
    );
    await user.click(screen.getByRole('link', { name: 'Resource list' }));
    await user.click(screen.getByRole('link', { name: 'Event stream' }));
    await openWithShortcut(user);

    const recent = within(screen.getByRole('group', { name: 'Recently visited' }));
    expect(recent.getByRole('option')).toHaveAccessibleName(/^Events, E, Resource type/);
  });

  it('should keep recent visits separate when the user or impersonation changes', async () => {
    const user = userEvent.setup();
    const { store } = renderCommandPalette();
    act(() => {
      store.dispatch(setUser({ uid: 'first' }));
    });
    await openWithShortcut(user);
    await user.keyboard('events{Enter}');
    await openWithShortcut(user);
    await user.keyboard('search{Enter}');
    await openWithShortcut(user);
    expect(screen.getByRole('group', { name: 'Recently visited' })).toBeVisible();

    act(() => {
      store.dispatch(beginImpersonate('User', 'developer', []));
    });
    expect(screen.queryByRole('group', { name: 'Recently visited' })).not.toBeInTheDocument();
    act(() => {
      store.dispatch(endImpersonate());
    });
    expect(screen.getByRole('group', { name: 'Recently visited' })).toBeVisible();
    act(() => {
      store.dispatch(setUser({ uid: 'second' }));
    });
    expect(screen.queryByRole('group', { name: 'Recently visited' })).not.toBeInTheDocument();
  });

  it('should keep recent visits separate for each set of impersonated groups', async () => {
    const user = userEvent.setup();
    const { store } = renderCommandPalette();
    const impersonateWithGroups = (groups: string[]) =>
      act(() => {
        store.dispatch(beginImpersonate('UserWithGroups', 'developer', [], groups));
      });
    const groups = ['ops', 'dev'];
    impersonateWithGroups(groups);
    await openWithShortcut(user);
    await user.keyboard('events{Enter}');
    await openWithShortcut(user);
    await user.keyboard('search{Enter}');
    await openWithShortcut(user);
    expect(screen.getByRole('group', { name: 'Recently visited' })).toBeVisible();

    impersonateWithGroups(['ops']);
    expect(screen.queryByRole('group', { name: 'Recently visited' })).not.toBeInTheDocument();
    impersonateWithGroups(['dev', 'ops']);
    expect(screen.getByRole('group', { name: 'Recently visited' })).toBeVisible();
    expect(groups).toEqual(['ops', 'dev']);
  });

  it('should keep working when the browser blocks session storage', async () => {
    const user = userEvent.setup();
    const blocked = () => {
      throw new DOMException('Storage disabled', 'SecurityError');
    };
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
    renderCommandPalette();
    await openWithShortcut(user);
    await user.keyboard('events{Enter}');
    expect(screen.getByTestId('location')).toHaveTextContent('/events');
    await openWithShortcut(user);
    expect(screen.getByRole('group', { name: 'Pages' })).toBeVisible();
  });

  it('should highlight matches and follow keyboard selection across groups', async () => {
    const user = userEvent.setup();
    (useK8sWatchResource as jest.Mock).mockReturnValue([
      [{ metadata: { name: 'search-team' } }],
      true,
      null,
    ]);
    renderCommandPalette();
    await openWithShortcut(user);
    await user.keyboard('sear');

    const pages = within(screen.getByRole('group', { name: 'Pages' }));
    const page = pages.getByRole('option', { selected: true, name: 'Search, Home' });
    expect(within(page).getByText('Sear', { selector: 'mark' })).toBeVisible();
    expect(screen.getByText('Open')).toBeVisible();
    await user.keyboard('{ArrowDown}');

    const namespaces = within(screen.getByRole('group', { name: 'Namespaces' }));
    const namespace = namespaces.getByRole('option', { selected: true, name: 'search-team' });
    expect(within(namespace).getByText('sear', { selector: 'mark' })).toBeVisible();
    expect(screen.getByRole('combobox')).toHaveAttribute('aria-activedescendant', namespace.id);
    expect(screen.getByRole('combobox')).toHaveFocus();
    expect(screen.getByText('Switch')).toBeVisible();
    await user.tab();
    expect(screen.getByRole('radio', { name: 'All', checked: true })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Clear' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('combobox')).toHaveFocus();
    expect(namespace).toHaveAttribute('aria-selected', 'true');
  });

  it('should filter by keyboard, preserve the query and search all groups again', async () => {
    const user = userEvent.setup();
    renderCommandPalette();
    await openWithShortcut(user);
    await user.keyboard('kube');
    await user.tab();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: 'Pages', checked: true })).toHaveFocus();
    await user.keyboard('{Enter}');
    const input = screen.getByRole('combobox', { name: 'Search pages' });
    expect(input).toHaveFocus();
    expect(input).toHaveValue('kube');
    expect(screen.getByRole('heading', { name: 'No results found' })).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Search all' }));
    expect(input).toHaveFocus();
    expect(input).toHaveValue('kube');
    expect(screen.getByRole('option', { selected: true })).toHaveAccessibleName('kube-system');
  });

  it('should show and search resource acronyms without repeating them next to the title', async () => {
    const user = userEvent.setup();
    const model = {
      ...NodeModel,
      kind: 'PodMonitor',
      abbr: 'PM',
      apiGroup: 'monitoring.example.com',
      labelPluralKey: undefined,
      labelPlural: 'PodMonitors',
      plural: 'podmonitors',
      shortNames: ['pmon'],
    };
    renderWithProviders(
      <>
        <CommandPalette />
        <LocationDisplay />
      </>,
      {
        initialState: {
          k8s: ImmutableMap({
            RESOURCES: ImmutableMap({ models: ImmutableMap({ PodMonitor: model }) }),
          }),
        },
      },
    );
    await openWithShortcut(user);
    await user.click(screen.getByRole('radio', { name: 'Resources' }));
    const input = screen.getByRole('combobox', { name: 'Search resource types' });
    expect(input).toHaveFocus();
    expect(within(screen.getByRole('option')).getByText('PM')).toBeVisible();
    await user.keyboard('pm');
    const result = screen.getByRole('option', { selected: true, name: /^PodMonitors, PM,/ });
    expect(within(result).getByText('PM', { selector: 'mark' })).toBeVisible();
    expect(within(result).getAllByText(/^pm$/i)).toHaveLength(1);
    await user.keyboard('on');
    expect(within(result).getByText('pmon', { selector: 'mark' })).toBeVisible();
    expect(within(result).getByText('PM')).toBeVisible();
    await user.keyboard('{Enter}');
    expect(screen.getByTestId('location')).toHaveTextContent(
      '/k8s/cluster/monitoring.example.com~v1~PodMonitor',
    );
  });

  it('should offer to clear a search with no matches and restore keyboard focus', async () => {
    const user = userEvent.setup();
    renderCommandPalette();
    await openWithShortcut(user);

    await user.keyboard('zzz{ArrowDown}{Enter}');

    expect(screen.getByRole('heading', { name: 'No results found' })).toBeVisible();
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
    const input = screen.getByRole('combobox');
    expect(input).not.toHaveAttribute('aria-activedescendant');
    await user.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(input).toHaveFocus();
    expect(input).toHaveValue('');
    expect(screen.getByRole('option', { selected: true })).toHaveAccessibleName('Search, Home');
  });

  it('should move the active option with the arrow keys and wrap around', async () => {
    const user = userEvent.setup();
    renderCommandPalette();
    await openWithShortcut(user);
    const input = screen.getByRole('combobox');

    expect(input).toHaveAttribute(
      'aria-activedescendant',
      screen.getByRole('option', { name: /Search/ }).id,
    );

    await user.keyboard('{ArrowDown}');
    expect(input).toHaveAttribute(
      'aria-activedescendant',
      screen.getByRole('option', { name: /Events/ }).id,
    );

    await user.keyboard('{ArrowDown}');
    expect(input).toHaveAttribute(
      'aria-activedescendant',
      screen.getByRole('option', { name: /Search/ }).id,
    );

    await user.keyboard('{ArrowUp}');
    expect(input).toHaveAttribute(
      'aria-activedescendant',
      screen.getByRole('option', { name: /Events/ }).id,
    );
  });

  it('should go to the active page and close when the user presses Enter', async () => {
    const user = userEvent.setup();
    renderCommandPalette();
    await openWithShortcut(user);

    await user.keyboard('{ArrowDown}{Enter}');

    expect(screen.getByTestId('location')).toHaveTextContent('/events');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('should close when the user presses Escape', async () => {
    const user = userEvent.setup();
    renderCommandPalette();
    await openWithShortcut(user);

    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('should close when the user presses the shortcut again', async () => {
    const user = userEvent.setup();
    renderCommandPalette();
    await openWithShortcut(user);

    await user.keyboard('{Control>}k{/Control}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('should leave another open dialog and its draft alone when the user presses the shortcut', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <>
        <CommandPalette />
        <Modal isOpen variant="small" aria-label="Edit annotations">
          <ModalBody>
            <TextInput aria-label="Annotation value" />
          </ModalBody>
        </Modal>
      </>,
    );
    const draft = screen.getByRole('textbox', { name: 'Annotation value' });
    await user.type(draft, 'team=storage');

    await user.keyboard('{Control>}k{/Control}');

    expect(screen.queryByRole('dialog', { name: 'Search' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Edit annotations' })).toBeVisible();
    expect(draft).toHaveValue('team=storage');
    expect(draft).toHaveFocus();
  });

  it('should open while a collapsed drawer keeps its hidden focus-trapped panel', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <>
        <CommandPalette />
        <Drawer isExpanded={false}>
          <DrawerContent
            panelContent={
              <DrawerPanelContent focusTrap={{ enabled: true }}>Details</DrawerPanelContent>
            }
          >
            Items
          </DrawerContent>
        </Drawer>
      </>,
    );

    await openWithShortcut(user);

    expect(screen.getByRole('dialog', { name: 'Search' })).toBeVisible();
  });

  it('should offer no namespaces while the namespace bar is disabled, and offer them again once it unmounts', async () => {
    const user = userEvent.setup();
    const { rerender } = renderWithProviders(
      <>
        <CommandPalette />
        <NamespaceBar isDisabled />
      </>,
    );
    await openWithShortcut(user);

    await user.keyboard('kube');

    expect(screen.getByRole('heading', { name: 'No results found' })).toBeVisible();

    rerender(
      <>
        <CommandPalette />
      </>,
    );

    expect(await screen.findByRole('group', { name: 'Namespaces' })).toBeVisible();
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'kube-system',
    ]);
  });

  it('should offer a sidebar resource once in All and as a resource in Resources', async () => {
    const user = userEvent.setup();
    (useExtensions as jest.Mock).mockReturnValue([...navExtensions, nodesPage('home')]);
    renderWithProviders(
      <>
        <CommandPalette />
        <Link to="/k8s/cluster/nodes/worker-1">Worker</Link>
        <LocationDisplay />
      </>,
      { initialState: resourceState },
    );
    await user.click(screen.getByRole('link', { name: 'Worker' }));
    await openWithShortcut(user);
    await user.keyboard('nodes');
    expect(screen.getByRole('option')).toHaveAccessibleName('Nodes, Home');

    await user.click(screen.getByRole('radio', { name: 'Resources' }));
    const resources = within(screen.getByRole('group', { name: 'Resource types' }));
    expect(resources.getByRole('option', { selected: true })).toHaveAccessibleName(/^Nodes, N,/);

    await user.click(screen.getByRole('button', { name: 'Clear' }));
    const recent = within(screen.getByRole('group', { name: 'Recently visited' }));
    expect(recent.getByRole('option')).toHaveAccessibleName(/^Nodes, N, Resource type/);
    expect(screen.getAllByRole('option', { name: /^Nodes,/ })).toHaveLength(1);
    await user.keyboard('{Enter}');
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/k8s\/cluster\/core~v1~Node$/);
  });

  it('should list a resource type whose sidebar page sits in a hidden section', async () => {
    const user = userEvent.setup();
    (useExtensions as jest.Mock).mockReturnValue([...navExtensions, nodesPage('compute')]);
    renderWithProviders(<CommandPalette />, { initialState: resourceState });
    await openWithShortcut(user);

    await user.keyboard('nodes');

    expect(screen.getByRole('group', { name: 'Resource types' })).toBeVisible();
    expect(screen.getByRole('option', { name: /^Nodes/ })).toBeVisible();
  });

  it('should stay closed when the shortcut is pressed inside the web terminal', async () => {
    const user = userEvent.setup();
    renderCommandPalette();
    await openWithShortcut(user);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(screen.getByRole('textbox', { name: 'Terminal input' }));
    await user.keyboard('{Control>}k{/Control}');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
