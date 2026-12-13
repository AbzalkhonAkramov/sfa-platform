import { useEffect, useState, type ReactNode } from 'react';

// Окна, которые открываются из конфигураций списков (кнопки «Ещё», «Перевод между кассами» и т.п.).
type Render = (close: () => void) => ReactNode;
let push: ((r: Render | null) => void) | null = null;

export const openModal = (r: Render) => push?.(r);

export function ModalHost() {
  const [render, setRender] = useState<Render | null>(null);
  useEffect(() => {
    push = (r) => setRender(() => r);
    return () => {
      push = null;
    };
  }, []);
  return render ? <>{render(() => setRender(null))}</> : null;
}
