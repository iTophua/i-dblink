/**
 * 树上右键用到的「单行输入」弹窗（新建集合 / 新建索引 / 重命名）和几个破坏性操作的确认框。
 * 连接树右键菜单和对象页的工具栏共用，成功后由调用方决定怎么刷新。
 */
import { appModal } from '../../../utils/appModal';
import { api } from '../../../api';
import { getErrorMessage } from '../../../utils/getErrorMessage';
import type { MessageInstance } from 'antd/es/message/interface';
import type { TFunction } from 'i18next';

type PromptArgs = {
  connectionId: string;
  message: MessageInstance;
  t: TFunction;
  /** 操作成功后调用（刷新树、刷新右侧工作台） */
  onDone?: () => void;
};

function renderNamePrompt({
  label,
  defaultValue,
  placeholder,
  onChange,
}: {
  label: string;
  defaultValue?: string;
  placeholder: string;
  onChange: (value: string) => void;
}) {
  return (
    <div style={{ marginTop: 8 }}>
      <label style={{ display: 'block', marginBottom: 4, fontSize: 12 }}>{label}</label>
      <input
        autoFocus
        defaultValue={defaultValue}
        placeholder={placeholder}
        // 重命名时预填了原名：一进去全选，直接输入就是替换
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => onChange(e.target.value)}
        style={{
          width: '100%',
          padding: '6px 8px',
          border: '1px solid var(--border)',
          borderRadius: 6,
          background: 'var(--background)',
          color: 'var(--text-primary)',
          fontFamily: 'var(--font-family-code)',
        }}
      />
    </div>
  );
}

export function promptCreateMongoCollection({
  connectionId,
  database,
  message,
  t,
  onDone,
}: PromptArgs & { database: string }) {
  let name = '';
  appModal.confirm({
    title: t('common.mongodb.createCollection'),
    content: renderNamePrompt({
      label: t('common.mongodb.collectionName'),
      placeholder: 'users',
      onChange: (value) => {
        name = value;
      },
    }),
    okText: t('common.confirm'),
    cancelText: t('common.cancel'),
    onOk: async () => {
      const target = name.trim();
      if (!target) return;
      try {
        await api.mongoCreateCollection(connectionId, database, target);
        message.success(t('common.mongodb.collectionCreated', { name: target }));
        onDone?.();
      } catch (err: unknown) {
        message.error(getErrorMessage(err));
      }
    },
  });
}

export function promptCreateESIndex({ connectionId, message, t, onDone }: PromptArgs) {
  let name = '';
  appModal.confirm({
    title: t('common.elasticsearch.createIndex'),
    content: renderNamePrompt({
      label: t('common.elasticsearch.indexName'),
      placeholder: 'logs-2026',
      onChange: (value) => {
        name = value;
      },
    }),
    okText: t('common.confirm'),
    cancelText: t('common.cancel'),
    onOk: async () => {
      const target = name.trim();
      if (!target) return;
      try {
        await api.esCreateIndex(connectionId, target);
        message.success(t('common.elasticsearch.indexCreated', { name: target }));
        onDone?.();
      } catch (err: unknown) {
        message.error(getErrorMessage(err));
      }
    },
  });
}

export function promptCreateCouchDBDatabase({ connectionId, message, t, onDone }: PromptArgs) {
  let name = '';
  appModal.confirm({
    title: t('common.couchdb.createDatabase'),
    content: renderNamePrompt({
      label: t('common.couchdb.databaseName'),
      placeholder: 'mydb',
      onChange: (value) => {
        name = value;
      },
    }),
    okText: t('common.confirm'),
    cancelText: t('common.cancel'),
    onOk: async () => {
      const target = name.trim().toLowerCase();
      if (!target) return;
      try {
        await api.couchDBCreateDatabase(connectionId, target);
        message.success(t('common.couchdb.databaseCreated', { name: target }));
        onDone?.();
      } catch (err: unknown) {
        message.error(getErrorMessage(err));
      }
    },
  });
}

export function confirmDropCouchDBDatabase({
  connectionId,
  database,
  message,
  t,
  onDone,
}: PromptArgs & { database: string }) {
  appModal.confirm({
    title: t('common.tree.confirmDropDatabaseTitle'),
    content: t('common.tree.confirmDropDatabaseContent', { name: database }),
    okText: t('common.delete'),
    okType: 'danger',
    cancelText: t('common.cancel'),
    onOk: async () => {
      try {
        await api.couchDBDeleteDatabase(connectionId, database);
        message.success(t('common.tree.databaseDropped', { name: database }));
        onDone?.();
      } catch (err: unknown) {
        message.error(getErrorMessage(err));
      }
    },
  });
}

export function promptCreateMeiliIndex({ connectionId, message, t, onDone }: PromptArgs) {
  let uid = '';
  let pk = 'id';
  appModal.confirm({
    title: t('common.meilisearch.createIndex'),
    content: (
      <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div>
          <label style={{ display: 'block', marginBottom: 4, fontSize: 12 }}>
            {t('common.meilisearch.indexUid')}
          </label>
          <input
            autoFocus
            placeholder="movies"
            onChange={(e) => {
              uid = e.target.value;
            }}
            style={{
              width: '100%',
              padding: '6px 8px',
              border: '1px solid var(--border)',
              borderRadius: 6,
              background: 'var(--background)',
              color: 'var(--text-primary)',
              fontFamily: 'var(--font-family-code)',
            }}
          />
        </div>
        <div>
          <label style={{ display: 'block', marginBottom: 4, fontSize: 12 }}>
            {t('common.meilisearch.primaryKeyOptional')}
          </label>
          <input
            defaultValue="id"
            placeholder="id"
            onChange={(e) => {
              pk = e.target.value;
            }}
            style={{
              width: '100%',
              padding: '6px 8px',
              border: '1px solid var(--border)',
              borderRadius: 6,
              background: 'var(--background)',
              color: 'var(--text-primary)',
              fontFamily: 'var(--font-family-code)',
            }}
          />
        </div>
      </div>
    ),
    okText: t('common.confirm'),
    cancelText: t('common.cancel'),
    onOk: async () => {
      const target = uid.trim();
      if (!target) return;
      try {
        await api.meiliCreateIndex(connectionId, target, pk.trim());
        message.success(t('common.meilisearch.indexCreated', { name: target }));
        onDone?.();
      } catch (err: unknown) {
        message.error(getErrorMessage(err));
      }
    },
  });
}

export function confirmDropMeiliIndex({
  connectionId,
  index,
  message,
  t,
  onDone,
}: PromptArgs & { index: string }) {
  appModal.confirm({
    title: t('common.meilisearch.confirmDeleteIndex'),
    content: index,
    okText: t('common.delete'),
    okType: 'danger',
    cancelText: t('common.cancel'),
    onOk: async () => {
      try {
        await api.meiliDeleteIndex(connectionId, index);
        message.success(t('common.meilisearch.indexDeleted', { name: index }));
        onDone?.();
      } catch (err: unknown) {
        message.error(getErrorMessage(err));
      }
    },
  });
}

export function confirmDropESIndex({
  connectionId,
  index,
  message,
  t,
  onDone,
}: PromptArgs & { index: string }) {
  appModal.confirm({
    title: t('common.elasticsearch.confirmDeleteIndex'),
    content: index,
    okText: t('common.delete'),
    okType: 'danger',
    cancelText: t('common.cancel'),
    onOk: async () => {
      try {
        await api.esDeleteIndex(connectionId, index);
        message.success(t('common.elasticsearch.indexDeleted', { name: index }));
        onDone?.();
      } catch (err: unknown) {
        message.error(getErrorMessage(err));
      }
    },
  });
}

/** 重命名：预填原名，没改就关掉；改了交给 onSubmit（确定按钮等它完成） */
export function promptRename({
  title,
  label,
  value,
  t,
  onSubmit,
}: {
  title: string;
  label: string;
  value: string;
  t: TFunction;
  onSubmit: (next: string) => Promise<void>;
}) {
  let next = value;
  appModal.confirm({
    title,
    content: renderNamePrompt({
      label,
      defaultValue: value,
      placeholder: value,
      onChange: (text) => {
        next = text;
      },
    }),
    okText: t('common.confirm'),
    cancelText: t('common.cancel'),
    onOk: async () => {
      const target = next.trim();
      if (!target || target === value) return;
      await onSubmit(target);
    },
  });
}
