/** The original supplied SoCane artwork; no redrawn or substituted lettering. */
export function Logo({
  className = "",
  label = "SoCane — Sugarcane Juice",
}: {
  className?: string;
  label?: string;
}) {
  return (
    <span className={`socane-logo ${className}`}>
      <img
        src={`${import.meta.env.BASE_URL}brand/socane-logo.png`}
        alt={label}
        width="4500"
        height="4500"
      />
    </span>
  );
}
