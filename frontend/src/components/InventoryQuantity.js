const numbers = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

export default function InventoryQuantity({ value, unit }) {
  const label = unit?.trim();
  return (
    <>
      <bdi dir="ltr">{numbers.format(value ?? 0)}</bdi>
      {label && label !== "قطعة" && <small> {label}</small>}
    </>
  );
}
