"use client";
export function PrintButton() {
  return (
    <button onClick={() => window.print()} style={{ height: 32, padding: "0 14px", borderRadius: 4, border: "1px solid #0c1e31", background: "#0c1e31", color: "#fff", fontWeight: 600, cursor: "pointer" }}>
      Print or save as PDF
    </button>
  );
}
