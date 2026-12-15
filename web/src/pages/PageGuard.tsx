import { Component, type ReactNode } from 'react';
import { isServerMode } from '@/api/auth';
import { PageHeader } from '@/components/ui';
import { SERVER_PAGES } from './defs/serverOverrides';

/**
 * Разделы, у которых пока нет серверного API. В серверном режиме вместо них показывается
 * честная заглушка: ни демо-данных, ни «сохранения» в память браузера.
 */
export const NOT_CONNECTED: Record<string, string> = {
  '/audit/audits': 'Аудит торговых точек',
  '/audit/daily': 'Дневной отчёт аудита',
  '/audit/storecheck': 'Сторчек',
  '/audit/polls': 'Опросы',
  '/audit/settings': 'Настройки аудита',
  '/audit/facing': 'Доля полки (facing)',
  '/audit/prices': 'Анализ цен на полке',
  '/audit/sku': 'Присутствие SKU',
  '/clients/duplicates': 'Объединение клиентов',
  '/clients/equipment': 'Оборудование',
  '/clients/stock': 'Остатки у клиентов',
  '/clients/tara': 'Тара у клиентов',
  '/gps': 'GPS-мониторинг',
  '/gps/tracks': 'GPS-треки',
  '/plans': 'Планы продаж',
  '/plans/outlets': 'Планы по точкам',
  '/plans/products': 'Планы по товарам',
  '/plans/results': 'Выполнение планов',
  '/team/kpi/agents': 'KPI агентов',
  '/team/kpi/expeditors': 'KPI экспедиторов',
  '/team/kpi/supervisors': 'KPI супервайзеров',
  '/team/kpi/setup/agents': 'Настройка KPI агентов',
  '/team/kpi/setup/expeditors': 'Настройка KPI экспедиторов',
  '/team/kpi/setup/supervisors': 'Настройка KPI супервайзеров',
  '/team/limits': 'Лимиты',
  '/team/tasks': 'Задачи',
  '/team/teams': 'Команды',
  '/reports/tasks': 'Отчёт по задачам',
  '/reports/equipment': 'Отчёт по оборудованию',
  '/reports/tara': 'Отчёт по таре',
  '/reports/bonuses': 'Отчёт по бонусам',
  '/reports/bonus-accumulation': 'Накопительный бонус',
  '/reports/vansellers': 'Контроль ван-селлеров',
  '/settings/bonuses': 'Бонусы и акции',
  '/settings/bonuses/new': 'Новая акция',
  '/settings/knowledge': 'База знаний',
  '/settings/knowledge-categories': 'Категории базы знаний',
  '/settings/partners': 'Партнёры',
  '/warehouse/material': 'Материальный отчёт (в суммах)',
  '/integration-log': 'Журнал интеграций (журнал Telegram — в «Настройки → Интеграции»)',
  '/notifications': 'Уведомления',
  '/settings/backup': 'Резервное копирование',
};

function NotConnected({ title }: { title: string }) {
  return (
    <div className="page">
      <PageHeader title={title} />
      <div className="alert info">
        Раздел пока не подключён к серверу. Данные здесь не показываются и не сохраняются — он появится в следующих этапах.
      </div>
    </div>
  );
}

class Boundary extends Component<{ path: string; children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidUpdate(prev: { path: string }) {
    if (prev.path !== this.props.path && this.state.error) this.setState({ error: null });
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="page">
        <div className="alert warn">
          Страница не смогла открыться: {this.state.error.message}. Остальные разделы работают — перейдите в другой раздел или обновите страницу.
        </div>
      </div>
    );
  }
}

/** Обёртка страницы: заглушка для неподключённых разделов и защита от падения всего приложения. */
export function guardPage(path: string, page: () => ReactNode): () => ReactNode {
  // page() строит def страницы — вызываем его внутри Boundary, чтобы ошибка там тоже была поймана
  function Inner() {
    if (!isServerMode()) return <>{page()}</>;
    const title = NOT_CONNECTED[path];
    if (title) return <NotConnected title={title} />;
    return <>{(SERVER_PAGES[path] ?? page)()}</>;
  }
  return function GuardedPage() {
    return (
      <Boundary path={path}>
        <Inner />
      </Boundary>
    );
  };
}
