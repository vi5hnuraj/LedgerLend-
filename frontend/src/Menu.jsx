import { useEffect, useRef, useState } from "react";

// Dropdown anchored to its trigger. Closes on outside click and Escape;
// `children` receives a close function for items that should dismiss it.
export default function Menu({ trigger, label, title, className = "", menuClass = "", children }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="menu-wrap" ref={ref}>
      <button
        type="button"
        className={`${className} ${open ? "on" : ""}`}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={label}
        title={title || label}
        onClick={() => setOpen((o) => !o)}
      >
        {trigger}
      </button>
      {open && <div className={`menu ${menuClass}`}>{children(() => setOpen(false))}</div>}
    </div>
  );
}
