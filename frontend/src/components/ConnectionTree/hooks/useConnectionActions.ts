import { useCallback } from 'react';
import { App } from 'antd';
import { useTranslation } from 'react-i18next';
import type { Connection, ConnectionGroup } from '../../../stores/appStore';
import { useAppStore } from '../../../stores/appStore';
import { api } from '../../../api';
import { getErrorMessage } from '../../../utils/getErrorMessage';

export function useConnectionActions(
  connections: Connection[],
  groups: ConnectionGroup[],
  onSaveConnection: (data: any) => Promise<void>,
  onRefreshConnections?: () => void
) {
  const { t } = useTranslation();
  const { message } = App.useApp();

  const handleMoveConnection = useCallback(
    async (connectionId: string, targetGroupId: string) => {
      const conn = connections.find((c) => c.id === connectionId);
      if (!conn) return;
      try {
        await onSaveConnection({
          ...conn,
          id: conn.id,
          group_id: targetGroupId === 'default' ? null : targetGroupId,
        });
        const group = groups.find((g) => g.id === targetGroupId);
        message.success(t('common.movedToGroup', { name: group?.name || t('common.ungrouped') }));
      } catch (error: unknown) {
        message.error(t('common.moveFailed') + ': ' + getErrorMessage(error));
      }
    },
    [connections, groups, onSaveConnection]
  );

  const handleReorderConnection = useCallback(
    async (draggedId: string, targetId: string) => {
      const draggedConn = connections.find((c) => c.id === draggedId);
      const targetConn = connections.find((c) => c.id === targetId);
      if (!draggedConn || !targetConn) return;

      const sameGroupConns = connections.filter(
        (c) => (c.group_id || null) === (draggedConn.group_id || null)
      );
      const draggedIdx = sameGroupConns.findIndex((c) => c.id === draggedId);
      const targetIdx = sameGroupConns.findIndex((c) => c.id === targetId);
      if (draggedIdx === -1 || targetIdx === -1) return;

      const reordered = [...sameGroupConns];
      reordered.splice(draggedIdx, 1);
      reordered.splice(targetIdx, 0, draggedConn);

      const orders: Record<string, number> = {};
      reordered.forEach((c, i) => {
        orders[c.id] = i;
      });

      try {
        await api.reorderConnections(orders);
        onRefreshConnections?.();
        message.success(t('common.connectionReordered'));
      } catch (error: unknown) {
        message.error(t('common.reorderFailed') + ': ' + getErrorMessage(error));
      }
    },
    [connections, onRefreshConnections]
  );

  // 连接树右键的只读开关：后端按存储里的标记拦截，改完立即生效，不用重连
  const handleToggleReadOnly = useCallback(
    async (connectionId: string) => {
      const conn = connections.find((c) => c.id === connectionId);
      if (!conn) return;
      const next = !conn.read_only;
      try {
        await api.setConnectionOptions(connectionId, conn.environment || '', next);
        useAppStore.getState().updateConnection(connectionId, { read_only: next });
        message.success(
          t(
            next
              ? 'common.connectionEnv.readOnlyEnabled'
              : 'common.connectionEnv.readOnlyDisabled',
            { name: conn.name }
          )
        );
      } catch (error: unknown) {
        message.error(getErrorMessage(error));
      }
    },
    [connections, message, t]
  );

  return {
    handleMoveConnection,
    handleReorderConnection,
    handleToggleReadOnly,
  };
}
