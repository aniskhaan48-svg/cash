import InventoryQuantity from "./InventoryQuantity";

export default function InventoryMovements({ movements = [], showBalance = false }) {
  return (
    <div className="cb-stock-scroll">
      <table className="cb-stock-table" aria-label={showBalance ? "حركة المخزون خلال الفترة" : "آخر حركات المستودع"}>
        <thead>
          <tr>
            <th scope="col">التاريخ</th>
            <th scope="col">الصنف</th>
            <th scope="col">نوع الحركة</th>
            <th scope="col">الكمية</th>
            {showBalance && <th scope="col">الرصيد بعد الحركة</th>}
          </tr>
        </thead>
        <tbody>
          {movements.length === 0 && (
            <tr>
              <td className="cb-stock-empty" colSpan={showBalance ? 5 : 4}>
                {showBalance ? "لا توجد حركات في الفترة المحددة" : "لا توجد حركات مخزون حتى الآن"}
              </td>
            </tr>
          )}
          {movements.map((movement) => (
            <tr key={movement.id}>
              <td><bdi dir="ltr">{movement.date?.slice(0, 10) || "—"}</bdi></td>
              <th scope="row">{movement.itemName}</th>
              <td className={movement.type === "IN" ? "cb-stock-in" : "cb-stock-out"}>
                {movement.type === "IN" ? "إدخال" : "استهلاك"}
              </td>
              <td><InventoryQuantity value={movement.quantity} unit={movement.unit} /></td>
              {showBalance && <td><InventoryQuantity value={movement.balanceAfter} /></td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
