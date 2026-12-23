import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { UploadPdf } from "./UploadPdf.js";
import { RenewalsStrip } from "./RenewalsStrip.js";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const wrap = (ui: ReactElement) => render(<RouterProvider router={createMemoryRouter([{ path: "/", element: ui }])} />);
const pdf = (name = "paper.pdf", type = "application/pdf", size = 100) => new File([new Uint8Array(size)], name, { type });

function mockUpload(status: number, body: unknown): { forms: FormData[] } {
  const forms: FormData[] = [];
  vi.stubGlobal("fetch", vi.fn((_u: RequestInfo | URL, init?: RequestInit) => {
    if (init?.body instanceof FormData) forms.push(init.body);
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  }));
  return { forms };
}
const choose = (f: File) => fireEvent.change(screen.getByLabelText("Upload a PDF"), { target: { files: [f] } });

describe("UploadPdf", () => {
  it("shows the rights notice and uploads as multipart", async () => {
    const { forms } = mockUpload(201, { documentId: "d9", created: true });
    wrap(<UploadPdf />);
    expect(screen.getByText(/right to store/i)).toBeTruthy();
    choose(pdf());
    expect(await screen.findByRole("link", { name: /open it/i })).toBeTruthy();
    expect((forms[0]!.get("file") as File).name).toBe("paper.pdf");
  });

  it("refuses non-PDFs and oversize files without calling the server", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    wrap(<UploadPdf />);
    choose(pdf("notes.txt", "text/plain"));
    expect(await screen.findByText(/only pdf/i)).toBeTruthy();
    choose(pdf("big.pdf", "application/pdf", 51 * 1024 * 1024));
    expect(await screen.findByText(/over 50 MB/i)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("points to the existing copy on a duplicate", async () => {
    mockUpload(409, { error: "duplicate_file", documentId: "old1" });
    wrap(<UploadPdf />);
    choose(pdf());
    expect(await screen.findByText(/already uploaded/i)).toBeTruthy();
    expect(screen.getByRole("link", { name: /open it/i }).getAttribute("href")).toBe("/read/old1");
  });

  it("explains a full quota", async () => {
    mockUpload(413, { error: "quota_exceeded" });
    wrap(<UploadPdf />);
    choose(pdf());
    expect(await screen.findByText(/used all your file storage/i)).toBeTruthy();
  });
});

describe("RenewalsStrip", () => {
  const iso = (d: number) => { const x = new Date(); x.setDate(x.getDate() + d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`; };
  const src = (o: object) => ({ id: "s", name: "N", homepageUrl: null, type: "journal", isPaid: true, accessVia: "personal", proxyPrefix: null, costAmount: null, costCurrency: null, billingPeriod: null, renewsOn: null, notes: "", ...o });

  it("lists paid sources renewing within 30 days only", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify({ sources: [src({ id: "1", name: "Soon", renewsOn: iso(5) }), src({ id: "2", name: "Far", renewsOn: iso(90) }), src({ id: "3", name: "FreeOne", isPaid: false, renewsOn: iso(2) })] })))));
    wrap(<RenewalsStrip />);
    expect(await screen.findByText("Soon")).toBeTruthy();
    expect(screen.queryByText("Far")).toBeNull();
    expect(screen.queryByText("FreeOne")).toBeNull();
  });

  it("draws nothing when nothing is due", async () => {
    const f = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ sources: [src({ renewsOn: iso(90) })] }))));
    vi.stubGlobal("fetch", f);
    const { container } = wrap(<RenewalsStrip />);
    await waitFor(() => expect(f).toHaveBeenCalled());
    expect(container.querySelector(".readnext")).toBeNull();
  });
});
