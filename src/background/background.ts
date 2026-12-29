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
    const storedApplications = stored.wantedData || [];
    currentApplications = storedApplications;

    const saveAndNotifyProgress = async (current: number, total: number) => {
      const progress =
        total > 0 ? Math.min(Math.floor((current / total) * 100), 100) : 100;

      await chrome.storage.local.set({
        wantedData: currentApplications,
        wantedLastUpdated: new Date().toISOString(),
        wantedSyncState: {
          inProgress: true,
          progress,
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

    let fetchedApplications: CommonApplication[] = [];
    let total = 0;
    let offset = 0;
    let hasMore = true;

    // 이전 지원 내역의 상태 변경도 반영되도록 매번 전체 내역을 조회합니다.
    while (hasMore) {
      try {
        const response = await wantedApi(offset);
        const page: WantedApplication[] = response.applications || [];
        const fetchedCount = fetchedApplications.length;

        if (offset === 0) total = response.summary.active;

        fetchedApplications = mergeApplications(
          fetchedApplications,
          page.map(transformApplication),
        );

        // 중간에 실패해도 기존 내역이 사라지지 않도록 합쳐서 저장합니다.
        currentApplications = mergeApplications(
          fetchedApplications,
          storedApplications,
        );
        await saveAndNotifyProgress(fetchedApplications.length, total);

        hasMore =
          page.length === limit && fetchedApplications.length > fetchedCount;
        offset += limit;
      } catch (error) {
        console.error(`${offset} 번째 데이터를 호출에서 에러가 발생함:`, error);
        throw error;
      }
    }

    // 전체를 빠짐없이 조회했다면, 지원 취소 등으로 원티드에서 사라진 내역은 제거합니다.
    if (fetchedApplications.length >= total) {
      currentApplications = fetchedApplications;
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
