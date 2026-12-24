import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

interface Ctx {
  label: string | null;
  setLabel: (l: string | null) => void;
}

const BreadcrumbContext = createContext<Ctx>({ label: null, setLabel: () => undefined });

export function BreadcrumbProvider({ children }: { children: ReactNode }) {
  const [label, setLabel] = useState<string | null>(null);
  const value = useMemo(() => ({ label, setLabel }), [label]);
  return <BreadcrumbContext.Provider value={value}>{children}</BreadcrumbContext.Provider>;
}

export const useBreadcrumbLabel = () => useContext(BreadcrumbContext).label;

/** Detail pages call this with the record's name so the last breadcrumb is readable instead of an id. */
export function useCrumb(label: string | null | undefined) {
  const { setLabel } = useContext(BreadcrumbContext);
  useEffect(() => {
    setLabel(label ?? null);
    return () => setLabel(null);
  }, [label, setLabel]);
}
