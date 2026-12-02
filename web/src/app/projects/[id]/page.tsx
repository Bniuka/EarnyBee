import { ProjectDetailStudio } from "@/components/studio/ProjectDetailStudio";

export default async function ProjectDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ProjectDetailStudio projectId={id} />;
}
