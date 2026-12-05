import { memo } from 'react';
import {
  AccordionContent,
  AccordionItem,
  AccordionToggle,
  Icon,
  Label,
} from '@patternfly/react-core';
import { css } from '@patternfly/react-styles';
import { useTranslation } from 'react-i18next';
import { typeFilter, getLastTime } from '@console/internal/components/events';
import { timeFormatter } from '@console/internal/components/utils/datetime';
import { ResourceIcon } from '@console/internal/components/utils/resource-icon';
import { ResourceLink } from '@console/internal/components/utils/resource-link';
import type { EventKind } from '@console/internal/module/k8s';
import { referenceFor } from '@console/internal/module/k8s';
import { YellowExclamationTriangleIcon } from '../../status/icons';

const propsAreEqual = (prevProps: EventItemProps, nextProps: EventItemProps) =>
  prevProps.event.metadata.uid === nextProps.event.metadata.uid &&
  (prevProps.similar?.length ?? 0) === (nextProps.similar?.length ?? 0) &&
  getLastTime(prevProps.event) === getLastTime(nextProps.event) &&
  prevProps.isExpanded === nextProps.isExpanded &&
  prevProps.onToggle === nextProps.onToggle;

const EventItem = memo<EventItemProps>(({ event, similar = [], isExpanded, onToggle }) => {
  const { t } = useTranslation('console-shared');
  const { involvedObject, message, metadata } = event;
  const lastTime = getLastTime(event);
  const isWarning = typeFilter('warning', event);
  const expanded = isExpanded(metadata.uid);
  return (
    <AccordionItem isExpanded={expanded}>
      <AccordionToggle
        onClick={() => onToggle(metadata.uid)}
        id={metadata.uid}
        className={css('co-recent-item__toggle', {
          'co-recent-item--warning': isWarning && expanded,
        })}
      >
        <div className="co-recent-item__title">
          <div className="co-recent-item__title-timestamp pf-v6-u-text-color-subtle">
            {lastTime ? (
              <span title={lastTime}>{timeFormatter.format(new Date(lastTime))}</span>
            ) : (
              '-'
            )}
          </div>
          <div className="co-recent-item__title-message">
            {isWarning && (
              <Icon iconSize="md" className="co-recent-item__icon">
                <YellowExclamationTriangleIcon
                  title={t('Warning')}
                  className="co-recent-item__icon--warning"
                />
              </Icon>
            )}
            {!expanded && (
              <>
                <ResourceIcon kind={involvedObject.kind} />
                <span className="co-recent-item__title-name">{involvedObject.name}</span>
                <div className="co-recent-item__title-message-text">{message}</div>
                {similar.length > 0 && (
                  <Label isCompact className="co-recent-item__title-similar">
                    {t('+{{count}} more', { count: similar.length })}
                  </Label>
                )}
              </>
            )}
          </div>
        </div>
      </AccordionToggle>
      <AccordionContent
        className={css('co-recent-item__content', {
          'co-recent-item--warning': isWarning,
        })}
      >
        <div>
          <div className="co-recent-item__content-header">
            <ResourceLink
              className="co-recent-item__content-resourcelink"
              kind={referenceFor(involvedObject)}
              namespace={involvedObject.namespace}
              name={involvedObject.name}
              title={involvedObject.uid}
            />
          </div>
          <div className="co-recent-item__content-message">{message}</div>
          {similar.length > 0 && (
            <div className="co-recent-item__content-similar">
              <div className="pf-v6-u-text-color-subtle">
                {t('Same reason on {{count}} more objects:', { count: similar.length })}
              </div>
              {similar.map((e) => (
                <ResourceLink
                  key={e.metadata.uid}
                  kind={referenceFor(e.involvedObject)}
                  namespace={e.involvedObject.namespace}
                  name={e.involvedObject.name}
                  title={e.message}
                />
              ))}
            </div>
          )}
        </div>
      </AccordionContent>
    </AccordionItem>
  );
}, propsAreEqual);

export default EventItem;

type EventItemProps = {
  event: EventKind;
  /** Royal Road: older events with the same reason on other objects, shown as one row. */
  similar?: EventKind[];
  isExpanded: (key: string) => boolean;
  onToggle: (key: string) => void;
};
