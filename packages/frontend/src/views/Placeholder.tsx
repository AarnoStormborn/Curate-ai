import { Empty } from "../components/States.js";

export const Placeholder = ({ title }: { title: string }) => (
  <>
    <h2>{title}</h2>
    <Empty>Coming soon.</Empty>
  </>
);
