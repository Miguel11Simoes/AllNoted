import { useEffect, useState } from 'react';

export function getPath(): string[] {
  return location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
}

export function navigate(path: string) {
  location.hash = '#/' + path.replace(/^\/+/, '');
}

export function useRoute(): string[] {
  const [path, setPath] = useState(getPath);
  useEffect(() => {
    const on = () => setPath(getPath());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return path;
}
