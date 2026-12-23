import { useMemo, useSyncExternalStore, type AnchorHTMLAttributes, type ReactNode } from "react";

let url = new URL("http://test/");
let pattern = "/";
const listeners = new Set<() => void>();
function go(to: string): void {
  url = new URL(to, url);
  listeners.forEach((l) => l());
}
const useUrl = (): URL =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => url,
  );

const router = { push: go, replace: go };

// Like Next, these keep their identity until the URL changes; views use them as effect dependencies.
export const navigation = {
  usePathname: () => useUrl().pathname,
  useSearchParams: () => {
    const { search } = useUrl();
    return useMemo(() => new URLSearchParams(search), [search]);
  },
  useRouter: () => router,
  useParams: () => {
    const { pathname } = useUrl();
    return useMemo(() => {
      const parts = pathname.split("/");
      return Object.fromEntries(pattern.split("/").flatMap((p, i) => (p.startsWith(":") ? [[p.slice(1), parts[i] ?? ""]] : [])));
    }, [pathname]);
  },
};

export function Link({ href, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; children?: ReactNode }) {
  return (
    <a
      href={href}
      onClick={(e) => {
        onClick?.(e);
        if (!e.defaultPrevented) {
          e.preventDefault();
          go(href);
        }
      }}
      {...rest}
    />
  );
}

/** Start at `entry`; `path` names its parameters, e.g. "/read/:docId". */
export function at(path: string, element: ReactNode, entry = path): ReactNode {
  pattern = path;
  url = new URL(entry, "http://test/");
  return <>{element}</>;
}
