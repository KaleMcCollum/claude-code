import Link from "next/link";
import { milestonePath } from "@/lib/record-fields";
import { Fact } from "./RecordFacts";

/**
 * On the page of a to-do, an order deadline or a quote: the milestones of
 * the opening timeline that are tied to it (`milestonesTiedTo`), each a
 * link to the milestone. A tied milestone takes its date and its status
 * from this record. Draws nothing when no milestone is tied to it.
 */
export function OnTimeline({ milestones }: { milestones: { id: string; name: string }[] }) {
  if (milestones.length === 0) return null;
  return (
    <Fact label="On the timeline">
      {milestones.map((milestone, index) => (
        <span key={milestone.id}>
          {index > 0 && ", "}
          <Link href={milestonePath(milestone.id)}>{milestone.name}</Link>
        </span>
      ))}
    </Fact>
  );
}
