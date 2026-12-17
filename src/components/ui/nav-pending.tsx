"use client";

import { Suspense, useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";

/**
 * Thanh báo "đang chuyển trang" cố định ở mép trên (17/12/2026, đo: admin trước đây 0,4–1,4 giây trên điện thoại không có
 * phản hồi gì sau khi bấm). Hiện NGAY khi bấm link nội bộ hoặc gửi form tìm/lọc (`role="search"`), tắt khi URL đổi.
 * Không dùng loading.tsx: khung chờ làm nội dung tải đầy đủ hiện muộn hơn và React giữ khung chờ tối thiểu ~300 ms.
 * Không chiếm chỗ trong bố cục (fixed, cao 2px), không chặn thao tác. Dùng chung admin, cổng CTV, storefront.
 */
const SAFETY_MS = 15_000;

const here = () => location.pathname + location.search;

function linkTarget(event: MouseEvent): string | null {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const a = (event.target as Element | null)?.closest?.("a[href]");
  if (!(a instanceof HTMLAnchorElement)) return null;
  if ((a.target && a.target !== "_self") || a.hasAttribute("download")) return null;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin || url.pathname.startsWith("/api/")) return null;
  return url.pathname + url.search;
}

function formTarget(form: HTMLFormElement): string | null {
  if (form.getAttribute("role") !== "search" || form.method.toLowerCase() !== "get") return null;
  const url = new URL(form.getAttribute("action") || location.href, location.href);
  url.search = "";
  for (const [k, v] of new FormData(form)) if (typeof v === "string") url.searchParams.append(k, v);
  return url.pathname + url.search;
}

/** Tắt thanh khi đường dẫn hoặc query đổi (điều hướng đã hiển thị trang mới). */
function Settle({ setPending }: { setPending: (v: boolean) => void }) {
  const key = usePathname() + "?" + useSearchParams().toString();
  useEffect(() => setPending(false), [key, setPending]);
  return null;
}

export function NavPending() {
  const [pending, setPending] = useState(false);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = (target: string | null) => {
      if (!target || target === here()) return;
      setPending(true);
      clearTimeout(timer);
      timer = setTimeout(() => setPending(false), SAFETY_MS); // điều hướng bị huỷ (vd hộp xác nhận) → không treo thanh
    };
    const onClick = (e: MouseEvent) => start(linkTarget(e));
    const onSubmit = (e: SubmitEvent) => e.target instanceof HTMLFormElement && start(formTarget(e.target));
    const stop = () => setPending(false);
    // capture: chạy trước onClick của <Link> (Link gọi preventDefault rồi tự điều hướng).
    document.addEventListener("click", onClick, true);
    document.addEventListener("submit", onSubmit, true);
    window.addEventListener("popstate", stop);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("submit", onSubmit, true);
      window.removeEventListener("popstate", stop);
    };
  }, []);

  return (
    <>
      <Suspense fallback={null}>
        <Settle setPending={setPending} />
      </Suspense>
      <div
        aria-hidden
        data-nav-pending={pending ? "true" : undefined}
        className={`pointer-events-none fixed inset-x-0 top-0 z-[70] h-0.5 overflow-hidden ${pending ? "visible" : "invisible"}`}
      >
        <div className="h-full w-1/3 bg-primary motion-safe:animate-[nav-pending_1.1s_ease-in-out_infinite]" />
      </div>
    </>
  );
}
