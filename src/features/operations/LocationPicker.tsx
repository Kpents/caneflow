export interface StorageLocation {
  id: string;
  code: string;
  name: string;
  active: boolean;
  version: number;
}
export function locationName(
  locations: StorageLocation[] | undefined,
  id: string | null | undefined,
) {
  return id
    ? (locations?.find((l) => l.id === id)?.name ?? "Unknown location")
    : "Unassigned";
}
export default function LocationPicker({
  locations = [],
  label = "Storage location",
  name = "location_id",
}: {
  locations?: StorageLocation[];
  label?: string;
  name?: string;
}) {
  return (
    <label>
      {label}
      <select name={name} defaultValue="">
        <option value="">Unassigned</option>
        {locations
          .filter((l) => l.active)
          .map((l) => (
            <option key={l.id} value={l.id}>
              {l.code} · {l.name}
            </option>
          ))}
      </select>
    </label>
  );
}
