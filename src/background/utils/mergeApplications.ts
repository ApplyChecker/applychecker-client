import type { CommonApplication } from "../../popup/types";

// 같은 지원 내역이 양쪽에 있으면 앞쪽(primary)의 데이터를 사용합니다.
const mergeApplications = (
  primary: CommonApplication[],
  secondary: CommonApplication[],
): CommonApplication[] => {
  const primaryIds = new Set(primary.map((app) => app.application.id));

  return primary.concat(
    secondary.filter((app) => !primaryIds.has(app.application.id)),
  );
};

export default mergeApplications;
