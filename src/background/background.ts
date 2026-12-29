import type { WantedSyncState } from "../popup/types/messages";
import type { CommonApplication } from "../popup/types/index";

import parseSaraminHtml from "./utils/parseSaraminHtml";
import transformApplication from "./utils/transformApplication";
import mergeApplications from "./utils/mergeApplications";
import checkUpdateCooldown from "./utils/checkUpdateCooldown";

import wantedApi from "./apis/wantedApi";
import saraminApi from "./apis/saraminApi";

interface MessageResponse {
  success: boolean;
  data?: any;
  error?: string;
}

interface WantedApplication {
  id: number;
  status: string;
  status_reward: string;
  company_id: number;
  job: {
    id: number;
    company_name: string;
    position: string;
    location: string;
    formatted_reward_total: string;
    category: string;
  };
  create_time: string;
}

interface ChromeMessage {
  action: "fetchWantedData" | "fetchSaraminData";
}

chrome.runtime.onMessage.addListener(
  (
    request: ChromeMessage,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response: MessageResponse) => void,
  ): boolean => {
    if (request.action === "fetchWantedData") {
      (async () => {
        try {
          const cooldown = await checkUpdateCooldown("wanted");

          console.log("cooldown", cooldown);
          if (!cooldown.canUpdate) {
            sendResponse({ success: false, error: cooldown.message });
            return;
          }

          fetchWantedData()
            .then((data) => {
              sendResponse({ success: true, data });
            })
            .catch((error: Error) => {
              sendResponse({ success: false, error: error.message });
            });
        } catch (error) {
          sendResponse({
            success: false,
            error: "예기치 않은 오류가 발생했습니다.",
          });
        }
      })();

      return true;
    }

    if (request.action === "fetchSaraminData") {
      (async () => {
        try {
          const cooldown = await checkUpdateCooldown("saramin");

          console.log("cooldown", cooldown);
          if (!cooldown.canUpdate) {
            sendResponse({ success: false, error: cooldown.message });
            return;
          }

          fetchSaraminData()
            .then((data) => {
              sendResponse({ success: true, data });
            })
            .catch((error: Error) => {
              sendResponse({ success: false, error: error.message });
            });
        } catch (error) {
          sendResponse({
            success: false,
            error: "예기치 않은 오류가 발생했습니다.",
          });
        }
      })();

      return true;
    }

    return false;
  },
);

async function fetchWantedData(): Promise<CommonApplication[]> {
  let currentApplications: CommonApplication[] = [];

  const updateSyncState = async (state: Partial<WantedSyncState>) => {
    await chrome.storage.local.set({
      wantedSyncState: {
        inProgress: false,
        progress: 0,
        existingCount: currentApplications.length,
        ...state,
      },
    });
  };

  try {
    const limit: number = 20;

    const stored = await chrome.storage.local.get<{
      wantedData?: CommonApplication[];
    }>(["wantedData"]);
    if (stored.wantedData) currentApplications = stored.wantedData;

    const fetchPage = async (offset: number) => {
      try {
        const response = await wantedApi(offset);
        const applications: WantedApplication[] = response.applications || [];

        return {
          applications: applications.map(transformApplication),
          total: response.summary.active as number,
        };
      } catch (error) {
        console.error(`${offset} 번째 데이터를 호출에서 에러가 발생함:`, error);
        throw error;
      }
    };

    const saveAndNotifyProgress = async (total: number) => {
      const current = Math.min(currentApplications.length, total);

      await chrome.storage.local.set({
        wantedData: currentApplications,
        wantedLastUpdated: new Date().toISOString(),
        wantedSyncState: {
          inProgress: true,
          progress: Math.floor((current / total) * 100),
          existingCount: currentApplications.length,
        },
      });

      chrome.runtime.sendMessage({
        type: "progress",
        current,
        total,
      });

      chrome.runtime.sendMessage({
        type: "partialData",
        data: currentApplications,
      });
    };

    const storedStatus = new Map(
      currentApplications.map((app) => [app.application.id, app.status.main]),
    );
    const isStored = (app: CommonApplication) =>
      storedStatus.has(app.application.id);
    const isChanged = (app: CommonApplication) =>
      storedStatus.get(app.application.id) !== app.status.main;

    const { applications: firstPage, total } = await fetchPage(0);

    if (currentApplications.length >= total && !firstPage.some(isChanged)) {
      throw new Error("이미 최신 데이터입니다.");
    }

    // 새 지원 내역은 맨 앞에 추가되므로, 저장된 내역과 이어질 때까지 앞에서부터 조회합니다.
    // 중간에 실패했을 때 누락된 구간이 생기지 않도록 모두 조회한 뒤에 저장합니다.
    let latestApplications = firstPage;
    let page = firstPage;
    let offset = limit;

    while (
      storedStatus.size > 0 &&
      page.length === limit &&
      !page.some(isStored)
    ) {
      page = (await fetchPage(offset)).applications;
      latestApplications = mergeApplications(latestApplications, page);
      offset += limit;
    }

    currentApplications = mergeApplications(
      latestApplications,
      currentApplications,
    );
    await saveAndNotifyProgress(total);

    // 아직 저장하지 못한 이전 지원 내역을 이어서 조회합니다.
    offset = currentApplications.length;
    let hasMore = currentApplications.length < total;

    while (hasMore) {
      page = (await fetchPage(offset)).applications;

      if (page.length === 0) break;

      currentApplications = mergeApplications(currentApplications, page);
      await saveAndNotifyProgress(total);

      hasMore = page.length === limit;
      offset += limit;
    }

    await chrome.storage.local.set({
      wantedData: currentApplications,
      wantedLastUpdated: new Date().toISOString(),
      wantedSyncState: {
        inProgress: false,
        progress: 100,
        existingCount: currentApplications.length,
      },
    });

    return currentApplications;
  } catch (error) {
    const errorMessage = (error as Error).message;

    const isLoginError = errorMessage.includes("로그인 후 이용 가능합니다");

    await updateSyncState({
      inProgress: false,
      error: isLoginError ? "로그인이 필요합니다." : errorMessage,
    });

    throw new Error(`원티드 에러: ${(error as Error).message}`);
  }
}

async function fetchSaraminData(): Promise<CommonApplication[]> {
  try {
    const html = await saraminApi();
    const result = parseSaraminHtml(html);

    return result;
  } catch (error) {
    console.error("Saramin error:", error);
    throw new Error((error as Error).message);
  }
}
