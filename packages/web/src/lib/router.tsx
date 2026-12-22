"use client";
/** The few router calls the views use, on top of next/navigation. */
import NextLink from "next/link";
import { usePathname, useParams as useNextParams, useRouter, useSearchParams as useNextSearch } from "next/navigation";
import { useEffect, useState, type AnchorHTMLAttributes, type ReactNode } from "react";

type LinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & { to: string; children?: ReactNode };

export const Link = ({ to, ...rest }: LinkProps) => <NextLink href={to} {...rest} />;

export function NavLink({ to, ...rest }: LinkProps) {
  return <Link to={to} aria-current={usePathname() === to ? "page" : undefined} {...rest} />;
}

export function useNavigate(): (to: string, opts?: { replace?: boolean }) => void {
  const router = useRouter();
  return (to, opts) => (opts?.replace ? router.replace(to) : router.push(to));
}

export function useParams<T extends Record<string, string | undefined> = Record<string, string | undefined>>(): T {
  return useNextParams() as unknown as T;
}

export function useLocation(): { pathname: string; search: string; hash: string } {
  const pathname = usePathname();
  const search = useNextSearch().toString();
  const [hash, setHash] = useState("");
  useEffect(() => setHash(window.location.hash), [pathname, search]);
  return { pathname, search: search ? `?${search}` : "", hash };
}

export function useSearchParams(): [URLSearchParams, (next: URLSearchParams | Record<string, string>, opts?: { replace?: boolean }) => void] {
  const router = useRouter();
  const pathname = usePathname();
  const current = new URLSearchParams(useNextSearch().toString());
  return [
    current,
    (next, opts) => {
      const q = new URLSearchParams(next).toString();
      const url = q ? `${pathname}?${q}` : pathname;
      if (opts?.replace) router.replace(url, { scroll: false });
      else router.push(url, { scroll: false });
    },
  ];
}
