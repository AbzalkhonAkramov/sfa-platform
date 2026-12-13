import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Modal, useToast } from '@/components/ui';
import { db } from '@/mocks/db';

export function SupportPhoneModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const phone = String(db.company[0]?.supportPhone ?? '').trim();
  return (
    <Modal title="Телефон поддержки" onClose={onClose}>
      {phone ? (
        <div style={{ display: 'grid', gap: 10, justifyItems: 'start' }}>
          <a href={`tel:${phone.replace(/[^\d+]/g, '')}`} style={{ fontSize: 22, fontWeight: 700 }}>
            {phone}
          </a>
          <button className="btn" onClick={() => (navigator.clipboard?.writeText(phone), toast('Номер скопирован'))}>
            Скопировать номер
          </button>
        </div>
      ) : (
        <div className="alert info">Номер не задан.</div>
      )}
      <div className="small muted">
        Номер меняется в <Link to="/settings/company" onClick={onClose}>профиле компании</Link>.
      </div>
    </Modal>
  );
}

export function SupportChatModal({ onClose }: { onClose: () => void }) {
  const bot = String(db.company[0]?.telegramBot ?? '').replace(/^@/, '').trim();
  return (
    <Modal title="Чат поддержки" onClose={onClose}>
      {bot ? (
        <a className="btn primary" href={`https://t.me/${encodeURIComponent(bot)}`} target="_blank" rel="noopener noreferrer" style={{ alignSelf: 'flex-start' }}>
          Открыть чат @{bot} в Telegram
        </a>
      ) : (
        <div className="alert info">Telegram-бот ещё не указан. Укажите его имя в профиле компании — здесь появится ссылка на чат.</div>
      )}
      <div className="small muted">
        <Link to="/settings/company" onClick={onClose}>Профиль компании</Link> · <Link to="/settings/knowledge" onClick={onClose}>База знаний</Link>
      </div>
    </Modal>
  );
}

export function CredentialsModal({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const [login, setLogin] = useState('admin');
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [rep, setRep] = useState('');
  const err = !login.trim()
    ? 'Логин не может быть пустым'
    : next && next.length < 8
      ? 'Новый пароль — минимум 8 символов'
      : next && !(/\d/.test(next) && /[a-zа-я]/i.test(next))
        ? 'Пароль должен содержать буквы и цифры'
        : rep && next !== rep
          ? 'Пароли не совпадают'
          : '';
  const ready = !err && cur.length > 0 && (next ? next === rep : true);
  return (
    <Modal
      title="Логин и пароль"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Отмена
          </button>
          <button
            className="btn primary"
            disabled={!ready}
            onClick={() => {
              toast(next ? 'Пароль изменён. Другие сеансы будут завершены.' : 'Логин сохранён');
              onClose();
            }}
          >
            Сохранить
          </button>
        </>
      }
    >
      <label className="field">
        Логин
        <input className="input" value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" />
      </label>
      <label className="field">
        Текущий пароль
        <input className="input" type="password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" />
      </label>
      <label className="field">
        Новый пароль (необязательно)
        <input className="input" type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
      </label>
      <label className="field">
        Повторите новый пароль
        <input className="input" type="password" value={rep} onChange={(e) => setRep(e.target.value)} autoComplete="new-password" disabled={!next} />
      </label>
      {err && <div className="alert warn">{err}</div>}
      <div className="small muted">Вход по паролю подтверждается кодом из Telegram-бота (2FA).</div>
    </Modal>
  );
}
