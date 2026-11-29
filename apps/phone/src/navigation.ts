import type { NativeStackScreenProps } from "@react-navigation/native-stack";

export type RootStackParamList = {
  Connect: undefined;
  Inbox: undefined;
  Chat: { botId: string; threadId?: string };
  Bot: { botId: string };
  Computer: { botId: string };
  Browser: { botId: string; threadId?: string };
  Library: { botId: string };
  Routines: { botId: string };
  Permissions: { botId: string };
  Instructions: { botId: string };
  NewBot: undefined;
  Account: undefined;
  Usage: undefined;
  Devices: undefined;
  Apps: undefined;
  Vault: undefined;
  TimeZone: undefined;
  Computers: undefined;
  GroupChat: { groupId: string; threadId?: string };
  Group: { groupId: string };
  NewGroup: undefined;
  Providers: undefined;
  Model: { botId: string; threadId?: string };
};

export type ScreenProps<Name extends keyof RootStackParamList> = NativeStackScreenProps<RootStackParamList, Name>;

declare global {
  namespace ReactNavigation {
    interface RootParamList extends RootStackParamList {}
  }
}
