import { redirect } from "next/navigation";

// Ideas are a column of the board.
export default function IdeasPage() {
  redirect("/?ideas=1");
}
