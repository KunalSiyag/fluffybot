import { DarkTheme, NavigationContainer, type Theme } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { useEffect } from "react";
import { ActivityIndicator, StatusBar, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { Backdrop } from "./src/components/Backdrop";
import { FluffyAnimated } from "./src/mascot/Fluffy";
import type { RootStackParamList } from "./src/navigation";
import { AccountScreen } from "./src/screens/account/AccountScreen";
import { AppsScreen } from "./src/screens/account/AppsScreen";
import { ComputersScreen } from "./src/screens/account/ComputersScreen";
import { DevicesScreen } from "./src/screens/account/DevicesScreen";
import { TimeZoneScreen } from "./src/screens/account/TimeZoneScreen";
import { UsageScreen } from "./src/screens/account/UsageScreen";
import { VaultScreen } from "./src/screens/account/VaultScreen";
import { InstructionsScreen } from "./src/screens/bot/InstructionsScreen";
import { PermissionsScreen } from "./src/screens/bot/PermissionsScreen";
import { RoutinesScreen } from "./src/screens/bot/RoutinesScreen";
import { BotScreen } from "./src/screens/BotScreen";
import { ChatScreen } from "./src/screens/ChatScreen";
import { ComputerScreen } from "./src/screens/ComputerScreen";
import { BrowserScreen } from "./src/screens/BrowserScreen";
import { ConnectScreen } from "./src/screens/ConnectScreen";
import { GroupChatScreen } from "./src/screens/GroupChatScreen";
import { GroupScreen } from "./src/screens/GroupScreen";
import { NewGroupScreen } from "./src/screens/NewGroupScreen";
import { ProvidersScreen } from "./src/screens/account/ProvidersScreen";
import { ModelScreen } from "./src/screens/bot/ModelScreen";
import { InboxScreen } from "./src/screens/InboxScreen";
import { LibraryScreen } from "./src/screens/LibraryScreen";
import { NewBotScreen } from "./src/screens/NewBotScreen";
import { restoreSession, useApp } from "./src/store";
import { colors } from "./src/theme";

const Stack = createNativeStackNavigator<RootStackParamList>();

const theme: Theme = {
  ...DarkTheme,
  colors: { ...DarkTheme.colors, background: colors.background, card: colors.background, text: colors.text, primary: colors.accent, border: colors.border },
};

export default function App() {
  const restoring = useApp((state) => state.restoring);
  const signedIn = useApp((state) => state.session !== null);

  useEffect(() => {
    void restoreSession();
  }, []);

  return (
    <SafeAreaProvider>
      <StatusBar barStyle="light-content" />
      {restoring ? (
        <View style={{ flex: 1, backgroundColor: colors.background, alignItems: "center", justifyContent: "center", gap: 18 }}>
          <Backdrop />
          <FluffyAnimated size={140} color="chrome" mood="idle" accessibilityLabel="FluffyBot" />
          <ActivityIndicator color={colors.muted} />
        </View>
      ) : (
        <NavigationContainer theme={theme}>
          <Stack.Navigator screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }}>
            {signedIn ? (
              <>
                <Stack.Screen name="Inbox" component={InboxScreen} />
                <Stack.Screen name="Chat" component={ChatScreen} />
                <Stack.Screen name="Bot" component={BotScreen} />
                <Stack.Screen name="Computer" component={ComputerScreen} />
                <Stack.Screen name="Browser" component={BrowserScreen} />
                <Stack.Screen name="Library" component={LibraryScreen} />
                <Stack.Screen name="Routines" component={RoutinesScreen} />
                <Stack.Screen name="Permissions" component={PermissionsScreen} />
                <Stack.Screen name="Instructions" component={InstructionsScreen} />
                <Stack.Screen name="NewBot" component={NewBotScreen} options={{ presentation: "modal" }} />
                <Stack.Screen name="Account" component={AccountScreen} options={{ presentation: "modal" }} />
                <Stack.Screen name="Usage" component={UsageScreen} />
                <Stack.Screen name="Devices" component={DevicesScreen} />
                <Stack.Screen name="Apps" component={AppsScreen} />
                <Stack.Screen name="Vault" component={VaultScreen} />
                <Stack.Screen name="TimeZone" component={TimeZoneScreen} />
                <Stack.Screen name="Computers" component={ComputersScreen} />
                <Stack.Screen name="GroupChat" component={GroupChatScreen} />
                <Stack.Screen name="Group" component={GroupScreen} />
                <Stack.Screen name="NewGroup" component={NewGroupScreen} options={{ presentation: "modal" }} />
                <Stack.Screen name="Providers" component={ProvidersScreen} />
                <Stack.Screen name="Model" component={ModelScreen} options={{ presentation: "modal" }} />
              </>
            ) : (
              <Stack.Screen name="Connect" component={ConnectScreen} />
            )}
          </Stack.Navigator>
        </NavigationContainer>
      )}
    </SafeAreaProvider>
  );
}
