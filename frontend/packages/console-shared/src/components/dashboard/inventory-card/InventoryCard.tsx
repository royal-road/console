import type { FC, ReactNode } from 'react';
import { Icon } from '@patternfly/react-core';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type {
  InventoryItemTitleProps,
  InventoryItemBodyProps,
  InventoryItemStatusProps,
} from '@console/dynamic-plugin-sdk';

interface InventoryItemProps {
  children?: ReactNode;
}

const InventoryItem: FC<InventoryItemProps> = ({ children }) => (
  <div className="co-inventory-card__item">{children}</div>
);

export const InventoryItemLoading: FC = () => <div className="skeleton-inventory" />;

export const InventoryItemTitle: FC<InventoryItemTitleProps> = ({ children }) => (
  <div className="co-inventory-card__item-title">{children}</div>
);

export const InventoryItemBody: FC<InventoryItemBodyProps> = ({ error, children }) => {
  const { t } = useTranslation('console-shared');
  return (
    <div className="co-inventory-card__item-status">
      {error ? <div className="pf-v6-u-text-color-subtle">{t('Not available')}</div> : children}
    </div>
  );
};

export const InventoryItemStatus: FC<
  InventoryItemStatusProps & {
    /** Royal Road: names what the count counts, e.g. "failing". */
    label?: string;
    severity?: 'danger' | 'warning';
  }
> = ({ count, icon, linkTo, label, severity }) => {
  const body = (
    <>
      <span
        className={
          severity
            ? `co-inventory-card__status-count co-inventory-card__status-count--${severity}`
            : 'co-inventory-card__status-count'
        }
      >
        {label ? `${count} ${label}` : count}
      </span>{' '}
      <Icon size="xl">{icon}</Icon>
    </>
  );
  return (
    <div className="co-inventory-card__status">
      {linkTo ? <Link to={linkTo}>{body}</Link> : body}
    </div>
  );
};

export default InventoryItem;
