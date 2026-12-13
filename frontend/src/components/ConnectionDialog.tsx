import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Modal,
  Form,
  InputNumber,
  Select,
  App,
  Space,
  Switch,
  Button as AntButton,
  Row,
  Col,
  ColorPicker,
  Segmented,
} from 'antd';
import type { Rule } from 'antd/es/form';
import {
  UploadOutlined,
  ThunderboltOutlined,
  DatabaseOutlined,
  SafetyCertificateOutlined,
  KeyOutlined,
  SettingOutlined,
  FolderOutlined,
  CheckCircleFilled,
  CloseCircleFilled,
  SearchOutlined,
} from '@ant-design/icons';
import { GlobalInput, GlobalInputPassword } from './GlobalInput';
import { DatabaseIcon } from './DatabaseIcon';
import { DB_TYPE_COLORS } from '../styles/theme';
import { api } from '../api';
import i18n from '../i18n';
import type { DatabaseType } from '../types/api';
import {
  DB_DEFAULT_PORTS,
  isElasticsearchType,
  isInfluxDBType,
  isMeilisearchType,
  isMongoDBType,
  isPasswordOptionalType,
  isRedisType,
  isUsernameOptionalType,
} from '../utils/dbTypes';
import { getErrorMessage } from '../utils/getErrorMessage';
import { ENVIRONMENTS, normalizeEnvironment } from '../utils/connectionEnv';
import { parseConnectionUri } from '../utils/connectionUri';

export interface ConnectionFormData {
  id?: string;
  name: string;
  dbType: DatabaseType;
  host: string;
  port: number;
  username: string;
  password?: string;
  database?: string;
  group_id?: string;
  color?: string;
  // 环境（prod / staging / test / dev，空串为未设置）与只读保护
  environment?: string;
  readOnly?: boolean;
  // SSH
  sshEnabled?: boolean;
  sshHost?: string;
  sshPort?: number;
  sshUsername?: string;
  sshAuthMethod?: 'password' | 'key';
  sshPassword?: string;
  sshPrivateKeyPath?: string;
  sshPassphrase?: string;
  // SSL
  sslEnabled?: boolean;
  sslCaPath?: string;
  sslCertPath?: string;
  sslKeyPath?: string;
  sslSkipVerify?: boolean;
}

interface ConnectionDialogProps {
  open: boolean;
  editingData?: ConnectionFormData;
  onCancel: () => void;
  onSave: (data: ConnectionFormData) => Promise<void>;
}

const DB_TYPE_PORTS: Record<string, number> = DB_DEFAULT_PORTS;

const DB_TYPE_OPTIONS = [
  { value: 'mysql', label: 'MySQL', descKey: 'common.dbDescMySQL' },
  { value: 'postgresql', label: 'PostgreSQL', descKey: 'common.dbDescPostgreSQL' },
  { value: 'sqlite', label: 'SQLite', descKey: 'common.dbDescSQLite' },
  { value: 'mariadb', label: 'MariaDB', descKey: 'common.dbDescMariaDB' },
  { value: 'redis', label: 'Redis', descKey: 'common.dbDescRedis' },
  { value: 'valkey', label: 'Valkey', descKey: 'common.dbDescValkey' },
  { value: 'mongodb', label: 'MongoDB', descKey: 'common.dbDescMongoDB' },
  { value: 'elasticsearch', label: 'Elasticsearch', descKey: 'common.dbDescElasticsearch' },
  { value: 'meilisearch', label: 'Meilisearch', descKey: 'common.dbDescMeilisearch' },
  { value: 'influxdb', label: 'InfluxDB', descKey: 'common.dbDescInfluxDB' },
  { value: 'memcached', label: 'Memcached', descKey: 'common.dbDescMemcached' },
  { value: 'couchdb', label: 'CouchDB', descKey: 'common.dbDescCouchDB' },
  { value: 'tidb', label: 'TiDB', descKey: 'common.dbDescTiDB' },
  { value: 'cockroachdb', label: 'CockroachDB', descKey: 'common.dbDescCockroachDB' },
  { value: 'oceanbase', label: 'OceanBase', descKey: 'common.dbDescOceanBase' },
  { value: 'sqlserver', label: 'SQL Server', descKey: 'common.dbDescSQLServer' },
  { value: 'oracle', label: 'Oracle', descKey: 'common.dbDescOracle' },
  { value: 'dameng', label: i18n.t('common.damengLabel'), descKey: 'common.dbDescDameng' },
  { value: 'kingbase', label: i18n.t('common.kingbaseLabel'), descKey: 'common.dbDescKingbase' },
  { value: 'highgo', label: i18n.t('common.highgoLabel'), descKey: 'common.dbDescHighgo' },
  { value: 'vastbase', label: i18n.t('common.vastbaseLabel'), descKey: 'common.dbDescVastbase' },
  { value: 'opengauss', label: 'openGauss', descKey: 'common.dbDescOpenGauss' },
  { value: 'gaussdb', label: 'GaussDB', descKey: 'common.dbDescGaussDB' },
  { value: 'clickhouse', label: 'ClickHouse', descKey: 'common.dbDescClickhouse' },
  { value: 'tdengine', label: 'TDengine', descKey: 'common.dbDescTdengine' },
  { value: 'doris', label: 'Apache Doris', descKey: 'common.dbDescDoris' },
  { value: 'starrocks', label: 'StarRocks', descKey: 'common.dbDescStarRocks' },
  { value: 'redshift', label: 'Amazon Redshift', descKey: 'common.dbDescRedshift' },
  { value: 'greenplum', label: 'Greenplum', descKey: 'common.dbDescGreenplum' },
  { value: 'timescaledb', label: 'TimescaleDB', descKey: 'common.dbDescTimescaleDB' },
];

const DB_SEARCH_ALIASES: Record<string, string[]> = {
  postgresql: ['pg', 'postgres'],
  sqlserver: ['mssql', 'sql server'],
  sqlite: ['sqlite3', 'file'],
  dameng: ['dm', 'dm8'],
  kingbase: ['kb', 'kingbasees'],
  highgo: ['hg'],
  vastbase: ['vb'],
  clickhouse: ['ch', 'aiothouse'],
  tdengine: ['td', 'tsdb'],
  redis: ['kv', 'cache'],
  valkey: ['kv', 'cache', 'redis'],
  mongodb: ['mongo', 'doc', 'document'],
  elasticsearch: ['es', 'opensearch', 'search'],
  meilisearch: ['meili', 'ms', 'search', 'fulltext'],
  influxdb: ['influx', 'flux', 'tsdb'],
  memcached: ['mc', 'memcache', 'cache', 'kv'],
  couchdb: ['couch', 'doc', 'document'],
  tidb: ['pingcap'],
  cockroachdb: ['crdb', 'cockroach'],
  oceanbase: ['ob'],
  opengauss: ['og'],
  gaussdb: ['huawei', 'gd'],
  doris: ['apache doris', 'olap'],
  starrocks: ['sr', 'olap'],
  redshift: ['aws', 'rs'],
  greenplum: ['gp', 'mpp'],
  timescaledb: ['ts', 'timescale', 'hypertable', 'tsdb'],
};

const DB_CATEGORIES = [
  {
    nameKey: 'common.dbCategoryCommon',
    dbs: ['mysql', 'postgresql', 'sqlite', 'mariadb'],
  },
  {
    nameKey: 'common.dbCategoryNoSQL',
    dbs: ['redis', 'valkey', 'memcached', 'mongodb', 'couchdb', 'elasticsearch', 'meilisearch', 'influxdb'],
  },
  {
    nameKey: 'common.dbCategoryDistributed',
    dbs: ['tidb', 'cockroachdb', 'oceanbase'],
  },
  {
    nameKey: 'common.dbCategoryEnterprise',
    dbs: ['sqlserver', 'oracle'],
  },
  {
    nameKey: 'common.dbCategoryDomestic',
    dbs: ['dameng', 'kingbase', 'highgo', 'vastbase', 'opengauss', 'gaussdb'],
  },
  {
    nameKey: 'common.dbCategoryAnalytics',
    dbs: ['clickhouse', 'tdengine', 'doris', 'starrocks', 'redshift', 'greenplum', 'timescaledb'],
  },
];

/** 表单全量值（含按需渲染 Tab 上未挂载的字段，经 getFieldsValue(true) 读取） */
interface FullFormValues {
  name?: string;
  db_type?: string;
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  database?: string;
  color?: string;
  environment?: string;
  read_only?: boolean;
  use_ssh?: boolean;
  ssh_host?: string;
  ssh_port?: number;
  ssh_username?: string;
  ssh_auth_method?: 'password' | 'key';
  ssh_password?: string;
  ssh_key_path?: string;
  ssh_passphrase?: string;
  use_ssl?: boolean;
  ssl_ca_cert?: string;
  ssl_client_cert?: string;
  ssl_client_key?: string;
}

interface FilePickerFieldProps {
  label: string;
  name: string;
  placeholder: string;
  accept: string;
  required?: boolean;
  rules?: Rule[];
  /** 直接显示在输入框下面的错误文字（字段在没打开的页签上时校验触不到，由外面告诉它该显示什么） */
  error?: string;
  onBrowse: (fieldName: string, accept: string) => void;
}

// 文件路径输入框 + 选择按钮。带 name 的 Form.Item 必须包在 Space.Compact 里面：Compact
// 不往下传 value / onChange，包在外面的话输入框绑不到表单值——选了文件、编辑已有连接时
// 输入框都是空的
function FilePickerField({
  label,
  name,
  placeholder,
  accept,
  required,
  rules,
  error,
  onBrowse,
}: FilePickerFieldProps) {
  return (
    <Form.Item
      label={label}
      required={required}
      validateStatus={error ? 'error' : undefined}
      help={error}
      style={{ marginBottom: 16 }}
    >
      <Space.Compact style={{ width: '100%' }}>
        <Form.Item name={name} rules={rules} noStyle>
          <GlobalInput placeholder={placeholder} readOnly />
        </Form.Item>
        <AntButton icon={<UploadOutlined />} size="small" onClick={() => onBrowse(name, accept)} />
      </Space.Compact>
    </Form.Item>
  );
}

export function ConnectionDialog({ open, editingData, onCancel, onSave }: ConnectionDialogProps) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const [form] = Form.useForm();
  // SSH 隧道的认证方式决定下面显示密码还是私钥；没设过按密码算
  const sshAuthMethod = Form.useWatch('ssh_auth_method', form) || 'password';
  // 选了私钥文件，上面的红字就该消失
  const sshKeyPath = Form.useWatch('ssh_key_path', form);

  // 选择本地文件（SSL 证书 / SSH 私钥 / SQLite 文件），回填到表单字段
  const browseFile = useCallback(
    (fieldName: string, accept: string) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept;
      input.style.display = 'none';
      input.onchange = (e) => {
        const file = (e.target as HTMLInputElement).files?.[0];
        if (file) {
          const path = (file as any).path || file.name;
          form.setFieldValue(fieldName, path);
          message.success(`${t('common.fileSelected')}: ${file.name}`);
        } else {
          form.setFieldValue(fieldName, undefined);
        }
      };
      document.body.appendChild(input);
      input.click();
      document.body.removeChild(input);
    },
    [form, message, t]
  );
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  // 测试连接内联结果（toast 一闪而过，内联常驻直到表单再次修改）
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    latencyMs?: number;
    errorText?: string;
  } | null>(null);
  // 新建连接的未保存草稿：误关对话框（取消/遮罩/ESC）不清空表单，重开时恢复
  const hasDraftRef = useRef(false);
  // 本次会话是否为编辑已有连接（编辑关闭时清空表单，避免数据泄漏到下次新建）
  const sessionWasEditRef = useRef(false);
  const [activeTab, setActiveTab] = useState('general');
  // 私钥认证但没选私钥文件时，私钥文件下面那行红字。不从处理函数里去触发表单校验：字段在刚切过来
  // 的页签上，校验不保证作用得到它（实测紧接着调、隔一个宏任务调都静默通过），这里直接把文字显示出来
  const [keyFileError, setKeyFileError] = useState(false);
  const [dbType, setDbType] = useState<DatabaseType>(editingData?.dbType || 'mysql');
  const [dbTypeSearch, setDbTypeSearch] = useState('');
  const [uriInput, setUriInput] = useState('');
  const testCancelledRef = useRef(false);

  const filteredCategories = useMemo(() => {
    const q = dbTypeSearch.trim().toLowerCase();
    if (!q) {
      return DB_CATEGORIES.map((category) => ({
        ...category,
        items: category.dbs
          .map((dbValue) => DB_TYPE_OPTIONS.find((opt) => opt.value === dbValue))
          .filter((item): item is (typeof DB_TYPE_OPTIONS)[number] => Boolean(item)),
      }));
    }

    return DB_CATEGORIES.map((category) => {
      const catLabel = t(category.nameKey).toLowerCase();
      const catMatches = catLabel.includes(q);
      const items = category.dbs
        .map((dbValue) => DB_TYPE_OPTIONS.find((opt) => opt.value === dbValue))
        .filter((item): item is (typeof DB_TYPE_OPTIONS)[number] => {
          if (!item) return false;
          if (catMatches) return true;
          const label = item.label.toLowerCase();
          const val = item.value.toLowerCase();
          const desc = item.descKey ? t(item.descKey).toLowerCase() : '';
          const aliases = DB_SEARCH_ALIASES[item.value] || [];
          return (
            label.includes(q) ||
            val.includes(q) ||
            desc.includes(q) ||
            aliases.some((a) => a.includes(q))
          );
        });
      return { ...category, items };
    }).filter((cat) => cat.items.length > 0);
  }, [dbTypeSearch, t]);

  useEffect(() => {
    if (open) {
      sessionWasEditRef.current = !!editingData;
      const currentDbType = editingData?.dbType || 'mysql';
      setDbType(currentDbType);
      setActiveTab('general');
      if (editingData) {
        form.setFieldsValue({
          name: editingData?.name,
          db_type: currentDbType,
          host: editingData?.host || 'localhost',
          port: editingData?.port || DB_TYPE_PORTS[currentDbType],
          username: editingData?.username,
          password: editingData?.password,
          database: editingData?.database,
          color: editingData?.color,
          environment: normalizeEnvironment(editingData?.environment) || undefined,
          read_only: editingData?.readOnly || false,
          // SSH
          use_ssh: editingData?.sshEnabled || false,
          ssh_host: editingData?.sshHost,
          ssh_port: editingData?.sshPort || 22,
          ssh_username: editingData?.sshUsername,
          ssh_auth_method: editingData?.sshAuthMethod || 'password',
          ssh_password: editingData?.sshPassword,
          ssh_key_path: editingData?.sshPrivateKeyPath,
          ssh_passphrase: editingData?.sshPassphrase,
          // SSL
          use_ssl: editingData?.sslEnabled || false,
          ssl_ca_cert: editingData?.sslCaPath,
          ssl_client_cert: editingData?.sslCertPath,
          ssl_client_key: editingData?.sslKeyPath,
        });
      } else if (hasDraftRef.current) {
        // 上次新建未保存的草稿仍在表单里：保留，仅同步库类型
        form.setFieldsValue({ db_type: currentDbType });
      } else {
        // 全新表单：默认值
        form.setFieldsValue({
          db_type: currentDbType,
          host: 'localhost',
          port: DB_TYPE_PORTS[currentDbType],
          ssh_port: 22,
          ssh_auth_method: 'password',
        });
      }
    }
    // 注意：关闭时不 resetFields——误关对话框不该丢掉已填写的配置（草稿留在表单里）
  }, [open, editingData, form]);

  const handleDbTypeChange = useCallback(
    (value: string) => {
      setDbType(value as typeof dbType);
      form.setFieldsValue({ db_type: value });
      const defaultPort = DB_TYPE_PORTS[value];
      if (defaultPort && !editingData) {
        form.setFieldsValue({ port: defaultPort });
      }
    },
    [editingData, form]
  );

  // 从连接串填表单。显式点「解析并填充」是整份覆盖；粘贴进来的自动填充只在主机还是空的或默认值时做
  // （见输入框的 onPaste），免得把已经填好的内容悄悄换掉
  const applyConnectionUri = useCallback(
    (raw: string): boolean => {
      const parsed = parseConnectionUri(raw);
      if (!parsed.ok) {
        message.warning(
          parsed.reason === 'unsupported'
            ? t('common.uriImport.unsupported')
            : t('common.uriImport.invalid')
        );
        return false;
      }
      handleDbTypeChange(parsed.dbType);
      form.setFieldsValue({
        host: parsed.host,
        port: parsed.port,
        username: parsed.username,
        database: parsed.database,
        // 连接串里没写密码就留着不动（编辑已有连接时留空 = 沿用已存密码）
        ...(parsed.password ? { password: parsed.password } : {}),
        ...(parsed.dbType === 'sqlite' ? {} : { use_ssl: parsed.ssl }),
      });
      // 名称还空着时顺手起一个
      if (!String(form.getFieldValue('name') || '').trim()) {
        form.setFieldsValue({ name: parsed.database || parsed.host });
      }
      const label =
        DB_TYPE_OPTIONS.find((opt) => opt.value === parsed.dbType)?.label || parsed.dbType;
      message.success(t('common.uriImport.success', { type: label }));
      return true;
    },
    [form, handleDbTypeChange, message, t]
  );

  const handleTestConnection = useCallback(async () => {
    try {
      // 只校验基础必填字段；SSH/SSL/默认库等配置须从完整表单读取——
      // validateFields(字段列表) 的返回值只含列表内字段，此前 use_ssh 恒为
      // undefined，测试连接从不走 SSH 隧道（直连主机字段导致必然失败）。
      // getFieldsValue(true) 同时覆盖未挂载 Tab 的字段
      const values = await form.validateFields(['db_type', 'host', 'port', 'username', 'password']);
      const all = form.getFieldsValue(true) as FullFormValues;
      setTesting(true);
      testCancelledRef.current = false;

      const isSqlite = values.db_type === 'sqlite';
      const startedAt = performance.now();
      await api.testConnection(
        values.db_type,
        isSqlite ? '' : values.host,
        isSqlite ? 0 : values.port,
        isSqlite ? '' : values.username || '',
        values.password || '',
        isSqlite ? values.host : all.database,
        all.use_ssh
          ? {
              ssh_enabled: true,
              ssh_host: all.ssh_host,
              ssh_port: all.ssh_port,
              ssh_username: all.ssh_username,
              ssh_auth_method: all.ssh_auth_method || 'password',
              ssh_password: all.ssh_password,
              ssh_private_key_path: all.ssh_key_path,
              ssh_passphrase: all.ssh_passphrase,
            }
          : undefined,
        all.use_ssl
          ? {
              ssl_enabled: true,
              ssl_ca_path: all.ssl_ca_cert,
              ssl_cert_path: all.ssl_client_cert,
              ssl_key_path: all.ssl_client_key,
              ssl_skip_verify: false,
            }
          : undefined
      );

      if (testCancelledRef.current) return;

      setTestResult({ ok: true, latencyMs: Math.round(performance.now() - startedAt) });
    } catch (error: unknown) {
      if (testCancelledRef.current) return;
      if (error && typeof error === 'object' && 'errorFields' in error) return;
      setTestResult({ ok: false, errorText: getErrorMessage(error) });
    } finally {
      setTesting(false);
    }
  }, [form]);

  const handleCancelTest = useCallback(() => {
    testCancelledRef.current = true;
    setTesting(false);
    setTestResult(null);
  }, []);

  const handleOk = useCallback(async () => {
    try {
      // 各 Tab 字段按需渲染：validateFields() 只校验并返回"已挂载"的字段——
      // 停在其他 Tab 点保存时 SSH/SSL（或常规页字段）会整组缺失。
      // 用 getFieldsValue(true) 取全量存储值（含未挂载 Tab）合并，保证任意
      // Tab 点保存都携带完整配置
      const values = await form.validateFields();
      const merged = { ...form.getFieldsValue(true), ...values } as FullFormValues;

      const dbTypeValue = (merged.db_type || dbType) as ConnectionFormData['dbType'];
      const isSqlite = dbTypeValue === 'sqlite';
      // 必填项为空：多半在未挂载的常规页上（未触发字段校验标记）——
      // 切回常规页并补一次校验，让用户看到红色错误提示
      if (!merged.name?.trim() || (!isSqlite && !merged.host?.trim())) {
        setActiveTab('general');
        setTimeout(() => {
          form.validateFields(['name', 'host']).catch(() => {});
        }, 60);
        message.warning(t('common.incompleteConnectionInfo'));
        return;
      }
      // 私钥认证必须选了私钥文件：SSH 页没打开时这个必填规则不会执行，不拦的话会存下一个
      // 「私钥认证却没有私钥」的连接，等连接时才报认证失败
      if (merged.use_ssh && merged.ssh_auth_method === 'key' && !merged.ssh_key_path?.trim()) {
        setKeyFileError(true);
        setActiveTab('ssh');
        message.warning(t('common.privateKeyFileRequired'));
        return;
      }
      setSaving(true);

      await onSave({
        id: editingData?.id,
        name: merged.name || '',
        dbType: dbTypeValue,
        host: isSqlite ? '' : merged.host || '',
        port: isSqlite ? 0 : merged.port || 0,
        username: isSqlite ? '' : merged.username || '',
        password: merged.password,
        database: isSqlite ? merged.host : merged.database,
        group_id: editingData?.group_id,
        color: merged.color,
        environment: merged.environment || '',
        readOnly: !!merged.read_only,
        sshEnabled: !!merged.use_ssh,
        sshHost: merged.ssh_host,
        sshPort: merged.ssh_port,
        sshUsername: merged.ssh_username,
        sshAuthMethod: merged.ssh_auth_method || 'password',
        sshPassword: merged.ssh_password,
        sshPrivateKeyPath: merged.ssh_key_path,
        sshPassphrase: merged.ssh_passphrase,
        sslEnabled: !!merged.use_ssl,
        sslCaPath: merged.ssl_ca_cert,
        sslCertPath: merged.ssl_client_cert,
        sslKeyPath: merged.ssl_client_key,
        sslSkipVerify: false,
      });
      // 保存成功：草稿已消费，清空表单；测试结果随会话结束失效
      hasDraftRef.current = false;
      setTestResult(null);
      setKeyFileError(false);
      setDbTypeSearch('');
      form.resetFields();
    } catch (error: unknown) {
      if (error && typeof error === 'object' && 'errorFields' in error) return;
      message.error(`${t('common.operationFailed')}: ${getErrorMessage(error)}`);
    } finally {
      setSaving(false);
    }
  }, [form, editingData, onSave, dbType]);

  const handleCancel = useCallback(() => {
    // 编辑会话关闭即清空；新建会话保留草稿（误关不丢已填内容，重开恢复）
    setTestResult(null);
    setKeyFileError(false);
    setDbTypeSearch('');
    if (sessionWasEditRef.current) {
      form.resetFields();
      hasDraftRef.current = false;
    }
    onCancel();
  }, [form, onCancel]);

  const currentDbInfo = DB_TYPE_OPTIONS.find((opt) => opt.value === dbType);
  const currentDbColor =
    DB_TYPE_COLORS[dbType as keyof typeof DB_TYPE_COLORS] || DB_TYPE_COLORS.default;

  const getDbCategoryLabel = (nameKey: string) => {
    return t(nameKey);
  };

  const tabs = [
    { key: 'general', label: t('common.tabGeneral'), icon: <DatabaseOutlined /> },
    { key: 'ssl', label: 'SSL', icon: <SafetyCertificateOutlined /> },
    { key: 'ssh', label: 'SSH', icon: <KeyOutlined /> },
    { key: 'advanced', label: t('common.tabAdvanced'), icon: <SettingOutlined /> },
  ];

  return (
    <Modal
      title={null}
      open={open}
      onOk={handleOk}
      onCancel={handleCancel}
      confirmLoading={saving}
      width={800}
      transitionName=""
      maskTransitionName=""
      styles={{ body: { padding: 0 } }}
      footer={null}
      className="connection-dialog-modal"
      data-testid="connection-dialog"
    >
      <div style={{ display: 'flex', gap: 8, height: 520 }}>
        {/* 左侧数据库类型选择：独立圆角卡片，不再平铺贴到弹窗边缘 */}
        <div
          style={{
            width: 236,
            flexShrink: 0,
            backgroundColor: 'var(--background-toolbar)',
            border: '1px solid var(--border)',
            borderRadius: 12,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              padding: '14px 12px 6px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 13,
              fontWeight: 600,
              color: 'var(--text-secondary)',
              textTransform: 'uppercase',
              letterSpacing: 0.5,
            }}
          >
            <span>{t('common.selectDatabase')}</span>
            <span
              style={{
                fontSize: 11,
                fontWeight: 500,
                color: 'var(--text-tertiary)',
                fontFamily: 'var(--font-family-code)',
              }}
            >
              {filteredCategories.reduce((sum, c) => sum + c.items.length, 0)}
            </span>
          </div>
          <div style={{ padding: '0 10px 8px' }}>
            <GlobalInput
              size="small"
              allowClear
              value={dbTypeSearch}
              onChange={(e) => setDbTypeSearch(e.target.value)}
              onPressEnter={() => {
                const first = filteredCategories[0]?.items[0];
                if (first) handleDbTypeChange(first.value);
              }}
              prefix={<SearchOutlined style={{ color: 'var(--text-tertiary)', fontSize: 12 }} />}
              placeholder={t('common.searchDbTypePlaceholder')}
              data-testid="conn-db-type-search"
            />
          </div>
          <div style={{ flex: 1, overflow: 'auto', padding: '0 8px 12px' }}>
            {filteredCategories.length === 0 ? (
              <div
                data-testid="conn-db-type-empty"
                style={{
                  padding: '28px 12px',
                  textAlign: 'center',
                  fontSize: 12,
                  color: 'var(--text-tertiary)',
                }}
              >
                {t('common.noMatchingDbTypes')}
              </div>
            ) : (
              filteredCategories.map((category) => (
                <div key={category.nameKey} style={{ marginBottom: 8 }}>
                  <div
                    style={{
                      padding: '6px 8px',
                      fontSize: 11,
                      color: 'var(--text-tertiary)',
                      fontWeight: 500,
                    }}
                  >
                    {getDbCategoryLabel(category.nameKey)}
                  </div>
                  {category.items.map((dbInfo) => {
                    const dbValue = dbInfo.value;
                    const isActive = dbType === dbValue;
                    const color =
                      DB_TYPE_COLORS[dbValue as keyof typeof DB_TYPE_COLORS] ||
                      DB_TYPE_COLORS.default;

                    return (
                      <div
                        key={dbValue}
                        data-testid={`db-type-option-${dbValue}`}
                        data-active={isActive ? 'true' : 'false'}
                        onClick={() => handleDbTypeChange(dbValue)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 10,
                          padding: '8px 10px',
                          borderRadius: 6,
                          cursor: 'pointer',
                          marginBottom: 2,
                          backgroundColor: isActive ? `${color}18` : 'transparent',
                          borderLeft: isActive ? `3px solid ${color}` : '3px solid transparent',
                          transition: 'all 0.2s ease',
                        }}
                        onMouseEnter={(e) => {
                          if (!isActive) {
                            e.currentTarget.style.backgroundColor = 'var(--background-hover)';
                          }
                        }}
                        onMouseLeave={(e) => {
                          if (!isActive) {
                            e.currentTarget.style.backgroundColor = 'transparent';
                          }
                        }}
                      >
                        <DatabaseIcon type={dbValue} size={22} />
                        <div style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                          <span
                            style={{
                              fontSize: 13,
                              fontWeight: isActive ? 600 : 500,
                              color: isActive ? color : 'var(--text-primary)',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {dbInfo.label}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </div>

        {/* 右侧配置区域 */}
        <div
          style={{
            flex: 1,
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          {/* 头部信息 */}
          <div
            style={{
              padding: '16px 20px 12px',
              borderBottom: '1px solid var(--border)',
              display: 'flex',
              alignItems: 'center',
              gap: 12,
            }}
          >
            <DatabaseIcon type={dbType} size={28} />
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--text-primary)' }}>
                {editingData ? t('common.editConnection') : t('common.createNewConnection')}
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 2 }}>
                {currentDbInfo?.descKey ? t(currentDbInfo.descKey) : ''}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              {testing ? (
                <Space>
                  <AntButton loading size="small">
                    {t('common.testing')}
                  </AntButton>
                  {/* 红色无边框文案，与右侧"取消（关闭对话框）"按钮明确区分，避免误触 */}
                  <AntButton type="text" danger size="small" onClick={handleCancelTest}>
                    {t('common.cancelTest')}
                  </AntButton>
                </Space>
              ) : (
                <AntButton
                  icon={<ThunderboltOutlined />}
                  onClick={handleTestConnection}
                  size="small"
                  data-testid="conn-test-btn"
                >
                  {t('common.testConnection')}
                </AntButton>
              )}
              <AntButton onClick={handleCancel} size="small">
                {t('common.cancel')}
              </AntButton>
              <AntButton
                type="primary"
                onClick={handleOk}
                loading={saving}
                size="small"
                data-testid="conn-save-btn"
              >
                {editingData ? t('common.save') : t('common.create')}
              </AntButton>
            </div>
          </div>

          {/* 测试连接内联结果条 */}
          {testResult && (
            <div
              data-testid="conn-test-result"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '8px 20px',
                fontSize: 13,
                background: testResult.ok
                  ? 'var(--color-success-alpha-15)'
                  : 'var(--color-error-alpha-15)',
                borderBottom: `1px solid ${
                  testResult.ok ? 'var(--color-success-alpha-30)' : 'var(--color-error-alpha-30)'
                }`,
                color: testResult.ok ? 'var(--color-success)' : 'var(--color-error)',
              }}
            >
              {testResult.ok ? <CheckCircleFilled /> : <CloseCircleFilled />}
              <span>
                {testResult.ok
                  ? `${t('common.connectionTestSuccess')} · ${testResult.latencyMs}ms`
                  : `${t('common.connectionTestFailed')}: ${testResult.errorText}`}
              </span>
            </div>
          )}

          {/* Tab 导航 */}
          <div
            style={{
              display: 'flex',
              borderBottom: '1px solid var(--border)',
              padding: '0 20px',
              backgroundColor: 'var(--background-toolbar)',
            }}
          >
            {tabs.map((tab) => (
              <div
                key={tab.key}
                onClick={() => setActiveTab(tab.key)}
                style={{
                  padding: '10px 16px',
                  fontSize: 13,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  borderBottom:
                    activeTab === tab.key ? `2px solid ${currentDbColor}` : '2px solid transparent',
                  color: activeTab === tab.key ? currentDbColor : 'var(--text-secondary)',
                  fontWeight: activeTab === tab.key ? 600 : 500,
                  transition: 'all 0.2s ease',
                  marginBottom: -1,
                }}
                onMouseEnter={(e) => {
                  if (activeTab !== tab.key) {
                    e.currentTarget.style.color = 'var(--text-primary)';
                  }
                }}
                onMouseLeave={(e) => {
                  if (activeTab !== tab.key) {
                    e.currentTarget.style.color = 'var(--text-secondary)';
                  }
                }}
              >
                {tab.icon}
                {tab.label}
              </div>
            ))}
          </div>

          {/* Tab 内容 */}
          <div style={{ flex: 1, overflow: 'auto', padding: '16px 20px' }}>
            <Form
              form={form}
              layout="vertical"
              size="small"
              onValuesChange={() => {
                // 新建会话中的任意输入都视为产生草稿（预填不算，setFieldsValue 不触发本回调）
                if (!editingData) hasDraftRef.current = true;
                // 表单已改，上次的测试结果不再可信
                setTestResult(null);
              }}
              initialValues={{
                name: editingData?.name,
                db_type: editingData?.dbType || 'mysql',
                host: editingData?.host || 'localhost',
                port: editingData?.port || DB_TYPE_PORTS[editingData?.dbType || 'mysql'],
                username: editingData?.username,
                database: editingData?.database,
                connect_timeout: 30,
                query_timeout: 300,
                charset: 'utf8mb4',
              }}
            >
              {activeTab === 'general' && (
                <>
                  <div style={{ marginBottom: 12 }} data-testid="conn-uri-import">
                    <Space.Compact style={{ width: '100%' }}>
                      <GlobalInput
                        value={uriInput}
                        onChange={(e) => setUriInput(e.target.value)}
                        onPaste={(e) => {
                          const text = e.clipboardData.getData('text');
                          const host = String(form.getFieldValue('host') || '').trim();
                          // 主机还是空的或默认值（没东西可覆盖）时，粘贴进来的连接串直接解析填充；
                          // 已经填过主机就只把内容留在输入框里，要覆盖得显式点按钮
                          if (
                            text.trim() &&
                            (!host || host === 'localhost') &&
                            applyConnectionUri(text)
                          ) {
                            e.preventDefault();
                          }
                        }}
                        placeholder={t('common.uriImport.placeholder')}
                        onPressEnter={() => applyConnectionUri(uriInput)}
                        allowClear
                        data-testid="conn-uri-input"
                      />
                      <AntButton
                        data-testid="conn-uri-import-btn"
                        disabled={!uriInput.trim()}
                        onClick={() => applyConnectionUri(uriInput)}
                      >
                        {t('common.uriImport.button')}
                      </AntButton>
                    </Space.Compact>
                  </div>

                  <Form.Item
                    name="name"
                    label={t('common.connectionName')}
                    rules={[{ required: true, message: t('common.pleaseEnterConnectionName') }]}
                    style={{ marginBottom: 16 }}
                  >
                    <GlobalInput
                      placeholder={t('common.connectionNamePlaceholder')}
                      data-testid="conn-name-input"
                    />
                  </Form.Item>

                  {dbType === 'sqlite' ? (
                    <Form.Item
                      name="host"
                      label={t('common.databaseFilePath')}
                      rules={[{ required: true, message: t('common.pleaseEnterDatabaseFilePath') }]}
                      style={{ marginBottom: 16 }}
                    >
                      <Space.Compact style={{ width: '100%' }}>
                        <GlobalInput placeholder={t('common.exampleDatabasePath')} />
                        <AntButton
                          icon={<FolderOutlined />}
                          onClick={() => browseFile('host', '.db,.sqlite,.sqlite3,.db3')}
                        >
                          {t('common.browse')}
                        </AntButton>
                      </Space.Compact>
                    </Form.Item>
                  ) : (
                    <>
                      <Row gutter={16}>
                        <Col span={18}>
                          <Form.Item
                            name="host"
                            label={t('common.hostAddress')}
                            rules={[
                              { required: true, message: t('common.pleaseEnterHostAddress') },
                            ]}
                            style={{ marginBottom: 16 }}
                          >
                            <GlobalInput
                              placeholder={
                                isMongoDBType(dbType)
                                  ? t('common.mongoHostPlaceholder')
                                  : isElasticsearchType(dbType)
                                    ? t('common.esHostPlaceholder')
                                    : t('common.exampleLocalhost')
                              }
                              data-testid="conn-host-input"
                            />
                          </Form.Item>
                        </Col>
                        <Col span={6}>
                          <Form.Item
                            name="port"
                            label={t('common.port')}
                            rules={[{ required: true, message: t('common.pleaseEnterPort') }]}
                            style={{ marginBottom: 16 }}
                          >
                            <InputNumber
                              min={1}
                              max={65535}
                              style={{ width: '100%' }}
                              data-testid="conn-port-input"
                            />
                          </Form.Item>
                        </Col>
                      </Row>
                    </>
                  )}

                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Item
                        name="username"
                        label={
                          isInfluxDBType(dbType)
                            ? t('common.influxOrgLabel')
                            : t('common.username')
                        }
                        rules={[
                          {
                            required: !isUsernameOptionalType(dbType),
                            message: t('common.pleaseEnterUsername'),
                          },
                        ]}
                        style={{ marginBottom: 16 }}
                      >
                        <GlobalInput
                          placeholder={
                            isRedisType(dbType)
                              ? t('common.redisUsernamePlaceholder')
                              : isInfluxDBType(dbType)
                                ? t('common.influxOrgPlaceholder')
                                : dbType === 'oceanbase'
                                  ? t('common.oceanbaseUsernamePlaceholder')
                                  : t('common.exampleRoot')
                          }
                          data-testid="conn-username-input"
                        />
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item
                        name="password"
                        label={
                          isInfluxDBType(dbType)
                            ? t('common.influxTokenLabel')
                            : isMeilisearchType(dbType)
                              ? t('common.meilisearch.apiKeyLabel')
                              : t('common.mainLayout.password')
                        }
                        rules={[
                          {
                            required: !editingData && !isPasswordOptionalType(dbType),
                            message: t('common.pleaseEnterPassword'),
                          },
                        ]}
                        style={{ marginBottom: 16 }}
                      >
                        <GlobalInputPassword
                          placeholder={
                            editingData
                              ? t('common.leaveBlankKeepPassword')
                              : isInfluxDBType(dbType)
                                ? t('common.influxTokenPlaceholder')
                                : isPasswordOptionalType(dbType)
                                  ? t('common.passwordOptionalPlaceholder')
                                  : t('common.pleaseEnterPassword')
                          }
                          autoComplete="new-password"
                          data-testid="conn-password-input"
                        />
                      </Form.Item>
                    </Col>
                  </Row>

                  <Form.Item
                    name="database"
                    label={
                      isRedisType(dbType)
                        ? t('common.redisDbIndexLabel')
                        : isInfluxDBType(dbType)
                          ? t('common.influxBucketLabel')
                          : t('common.databaseName')
                    }
                    style={{ marginBottom: 16 }}
                  >
                    <GlobalInput
                      placeholder={
                        isRedisType(dbType)
                          ? t('common.redisDbIndexPlaceholder')
                          : isInfluxDBType(dbType)
                            ? t('common.influxBucketPlaceholder')
                            : t('common.exampleMydbOptional')
                      }
                      data-testid="conn-database-input"
                    />
                  </Form.Item>

                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Item
                        name="environment"
                        label={t('common.connectionEnv.label')}
                        style={{ marginBottom: 16 }}
                      >
                        <Select
                          allowClear
                          data-testid="conn-environment-select"
                          placeholder={t('common.connectionEnv.unset')}
                          options={ENVIRONMENTS.map((meta) => ({
                            value: meta.value,
                            label: (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                <span
                                  style={{
                                    width: 8,
                                    height: 8,
                                    borderRadius: '50%',
                                    background: meta.color,
                                  }}
                                />
                                {t(meta.labelKey)}
                              </span>
                            ),
                          }))}
                        />
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item
                        name="read_only"
                        label={t('common.connectionEnv.toggleReadOnly')}
                        valuePropName="checked"
                        style={{ marginBottom: 16 }}
                      >
                        <Switch data-testid="conn-read-only-switch" />
                      </Form.Item>
                    </Col>
                  </Row>
                  <div
                    style={{
                      color: 'var(--text-tertiary)',
                      fontSize: 12,
                      margin: '-4px 0 16px',
                      lineHeight: 1.6,
                    }}
                  >
                    {t('common.connectionEnv.desc')}
                    <br />
                    {t('common.connectionEnv.readOnlyDesc')}
                    <br />
                    {t('common.connectionEnv.readOnlyHint')}
                  </div>

                  <Form.Item
                    name="color"
                    label={t('common.markColor')}
                    style={{ marginBottom: 16 }}
                    extra={t('common.markColorExtra')}
                    getValueFromEvent={(color) => color?.toHex() || ''}
                    getValueProps={(value) => ({
                      value: value
                        ? typeof value === 'string'
                          ? value
                          : value.toHex()
                        : undefined,
                    })}
                  >
                    <ColorPicker showText />
                  </Form.Item>
                </>
              )}

              {activeTab === 'ssl' && (
                <>
                  <Form.Item
                    name="use_ssl"
                    label={t('common.enableSslTlsEncryption')}
                    valuePropName="checked"
                    style={{ marginBottom: 16 }}
                  >
                    <Switch size="small" />
                  </Form.Item>

                  <FilePickerField
                    label={t('common.caCertificate')}
                    name="ssl_ca_cert"
                    placeholder={t('common.selectCaCertificateFile')}
                    accept=".crt,.pem,.ca"
                    onBrowse={browseFile}
                  />

                  <Row gutter={16}>
                    <Col span={12}>
                      <FilePickerField
                        label={t('common.clientCertificate')}
                        name="ssl_client_cert"
                        placeholder={t('common.selectCertificate')}
                        accept=".crt,.pem,.cert"
                        onBrowse={browseFile}
                      />
                    </Col>
                    <Col span={12}>
                      <FilePickerField
                        label={t('common.clientPrivateKey')}
                        name="ssl_client_key"
                        placeholder={t('common.selectPrivateKey')}
                        accept=".key,.pem"
                        onBrowse={browseFile}
                      />
                    </Col>
                  </Row>

                  <div style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>
                    {t('common.sslConfigDescription')}
                  </div>
                </>
              )}

              {activeTab === 'ssh' && (
                <>
                  <Form.Item
                    name="use_ssh"
                    label={t('common.enableSshTunnel')}
                    valuePropName="checked"
                    style={{ marginBottom: 16 }}
                  >
                    <Switch size="small" />
                  </Form.Item>

                  <Row gutter={16}>
                    <Col span={18}>
                      <Form.Item
                        name="ssh_host"
                        label={t('common.sshHost')}
                        style={{ marginBottom: 16 }}
                      >
                        <GlobalInput placeholder={t('common.example1921681100')} />
                      </Form.Item>
                    </Col>
                    <Col span={6}>
                      <Form.Item
                        name="ssh_port"
                        label={t('common.port')}
                        initialValue={22}
                        style={{ marginBottom: 16 }}
                      >
                        <InputNumber min={1} max={65535} style={{ width: '100%' }} />
                      </Form.Item>
                    </Col>
                  </Row>

                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Item
                        name="ssh_username"
                        label={t('common.username')}
                        style={{ marginBottom: 16 }}
                      >
                        <GlobalInput placeholder={t('common.exampleRoot')} />
                      </Form.Item>
                    </Col>
                  </Row>

                  {/* 认证方式决定隧道走密码还是私钥（后端按 ssh_auth_method 选）。
                      此前只有私钥文件的输入框、没有开关：存下来的方法始终是 password，
                      选了私钥也照样用密码去认证 */}
                  <Form.Item
                    name="ssh_auth_method"
                    label={t('common.sshAuthMethod')}
                    style={{ marginBottom: 16 }}
                  >
                    <Segmented
                      options={[
                        { value: 'password', label: t('common.sshAuthPassword') },
                        { value: 'key', label: t('common.sshAuthPrivateKey') },
                      ]}
                    />
                  </Form.Item>

                  {sshAuthMethod === 'key' ? (
                    <>
                      <FilePickerField
                        label={t('common.privateKeyFile')}
                        name="ssh_key_path"
                        placeholder={t('common.selectPrivateKeyFilePath')}
                        accept=".pem,.key,.ppk"
                        required
                        rules={[{ required: true, message: t('common.privateKeyFileRequired') }]}
                        error={
                          keyFileError && !sshKeyPath?.trim()
                            ? t('common.privateKeyFileRequired')
                            : undefined
                        }
                        onBrowse={browseFile}
                      />
                      <Form.Item
                        name="ssh_passphrase"
                        label={t('common.sshPassphrase')}
                        style={{ marginBottom: 16 }}
                      >
                        <GlobalInputPassword
                          placeholder={t('common.sshPassphrasePlaceholder')}
                          autoComplete="new-password"
                        />
                      </Form.Item>
                    </>
                  ) : (
                    <Form.Item
                      name="ssh_password"
                      label={t('common.mainLayout.password')}
                      style={{ marginBottom: 16 }}
                    >
                      <GlobalInputPassword
                        placeholder={t('common.sshPassword')}
                        autoComplete="new-password"
                      />
                    </Form.Item>
                  )}

                  <div style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>
                    {t('common.sshTunnelDescription')}
                  </div>
                </>
              )}

              {activeTab === 'advanced' && (
                <>
                  <Row gutter={16}>
                    <Col span={12}>
                      <Form.Item
                        name="connect_timeout"
                        label={t('common.connectionTimeoutSeconds')}
                        initialValue={30}
                        style={{ marginBottom: 16 }}
                      >
                        <InputNumber min={1} max={300} style={{ width: '100%' }} />
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item
                        name="query_timeout"
                        label={t('common.queryTimeoutSeconds')}
                        initialValue={300}
                        style={{ marginBottom: 16 }}
                      >
                        <InputNumber min={1} max={3600} style={{ width: '100%' }} />
                      </Form.Item>
                    </Col>
                  </Row>

                  <Form.Item
                    name="charset"
                    label={t('common.databaseProperties.charset')}
                    initialValue="utf8mb4"
                    style={{ marginBottom: 16 }}
                  >
                    <Select>
                      <Select.Option value="utf8mb4">utf8mb4</Select.Option>
                      <Select.Option value="utf8">utf8</Select.Option>
                      <Select.Option value="gbk">gbk</Select.Option>
                      <Select.Option value="latin1">latin1</Select.Option>
                    </Select>
                  </Form.Item>

                  <div style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>
                    {t('common.advancedConfigDescription')}
                  </div>
                </>
              )}
            </Form>
          </div>
        </div>
      </div>
    </Modal>
  );
}
