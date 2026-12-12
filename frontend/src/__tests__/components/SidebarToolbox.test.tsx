import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n';
import { SidebarAppControls, Toolbar } from '../../components/Toolbar';

function renderWithProviders(ui: React.ReactElement) {
  return render(
    <I18nextProvider i18n={i18n}>
      <ConfigProvider>{ui}</ConfigProvider>
    </I18nextProvider>
  );
}

describe('SidebarAppControls & SidebarToolbox', () => {
  const originalPlatform = navigator.platform;

  beforeEach(async () => {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    await i18n.changeLanguage('zh-CN');
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'platform', {
      value: originalPlatform,
      writable: true,
    });
  });

  it('renders unified Tools entry in sidebar bottom bar and dispatches menu actions', async () => {
    const received: string[] = [];
    const listener = (e: Event) => {
      received.push((e as CustomEvent<{ action: string }>).detail.action);
    };
    window.addEventListener('menu-action', listener);

    try {
      renderWithProviders(<SidebarAppControls />);

      const toolsBtn = screen.getByTestId('sidebar-tools');
      expect(toolsBtn).toHaveTextContent('工具');
      expect(screen.queryByTestId('sidebar-shortcuts')).not.toBeInTheDocument();

      fireEvent.click(toolsBtn);

      const panel = await screen.findByTestId('sidebar-toolbox-panel');
      expect(panel).toHaveTextContent('数据工程');
      expect(panel).toHaveTextContent('数据迁移');
      expect(panel).toHaveTextContent('数据对比与同步');
      expect(panel).toHaveTextContent('结构对比与同步');
      expect(panel).toHaveTextContent('分析与运维');
      expect(panel).toHaveTextContent('ER 图');
      expect(panel).toHaveTextContent('连接监控');
      expect(panel).toHaveTextContent('操作日志');
      expect(panel).toHaveTextContent('快捷工具');

      fireEvent.click(screen.getByTestId('toolbox-item-schema-compare'));
      expect(received).toEqual(['schema-compare']);

      // 点击后自动收起浮层，再次打开可点击快捷键设置入口
      await waitFor(() => {
        expect(toolsBtn).toHaveAttribute('aria-expanded', 'false');
      });

      fireEvent.click(toolsBtn);
      const shortcutsItem = await screen.findByTestId('toolbox-item-shortcuts');
      fireEvent.click(shortcutsItem);
      expect(received).toEqual(['schema-compare', 'open-shortcuts-settings']);
    } finally {
      window.removeEventListener('menu-action', listener);
    }
  });

  it('switches Toolbox copy when language changes to en-US', async () => {
    await i18n.changeLanguage('en-US');
    renderWithProviders(<SidebarAppControls />);

    const toolsBtn = screen.getByTestId('sidebar-tools');
    expect(toolsBtn).toHaveTextContent('Tools');

    fireEvent.click(toolsBtn);
    const panel = await screen.findByTestId('sidebar-toolbox-panel');
    expect(panel).toHaveTextContent('Data Engineering');
    expect(panel).toHaveTextContent('Data Migration');
    expect(panel).toHaveTextContent('Schema Compare & Sync');
    expect(panel).toHaveTextContent('Keyboard Shortcuts');
  });

  it('non-macOS Toolbar drops Window menu and exposes icon Toolbox trigger', async () => {
    Object.defineProperty(navigator, 'platform', {
      value: 'Win32',
      writable: true,
    });
    const listener = vi.fn();
    window.addEventListener('menu-action', listener);

    try {
      renderWithProviders(<Toolbar />);
      expect(screen.queryByRole('button', { name: '窗口' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: '编辑' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '工具' })).toBeInTheDocument();
      expect(screen.getByTestId('toolbar-tools')).toBeInTheDocument();
    } finally {
      window.removeEventListener('menu-action', listener);
    }
  });
});
