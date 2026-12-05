import type { EventKind } from '@console/internal/module/k8s';
import { groupSimilarEvents } from '../ActivityBody';

const event = (uid: string, reason: string, kind: string, name: string, type = 'Warning') =>
  ({
    metadata: { uid },
    type,
    reason,
    involvedObject: { kind, name, namespace: 'royal-road' },
  }) as EventKind;

describe('groupSimilarEvents', () => {
  it('folds events with the same reason on the same kind into the newest one', () => {
    const groups = groupSimilarEvents([
      event('1', 'BackOff', 'Pod', 'api-1'),
      event('2', 'Pulled', 'Pod', 'api-1', 'Normal'),
      event('3', 'BackOff', 'Pod', 'api-2'),
      event('4', 'BackOff', 'Deployment', 'api'),
    ]);

    expect(groups.map((g) => g.event.metadata.uid)).toEqual(['1', '2', '4']);
    expect(groups[0].similar.map((e) => e.involvedObject.name)).toEqual(['api-2']);
    expect(groups[1].similar).toEqual([]);
  });

  it('keeps events without a reason apart', () => {
    const groups = groupSimilarEvents([event('1', '', 'Pod', 'a'), event('2', '', 'Pod', 'b')]);
    expect(groups).toHaveLength(2);
  });
});
