// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.api

import io.ktor.client.HttpClient
import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.timeout
import io.ktor.client.plugins.websocket.WebSockets
import io.ktor.client.request.HttpRequestBuilder
import io.ktor.client.request.forms.MultiPartFormDataContent
import io.ktor.client.request.forms.formData
import io.ktor.client.request.header
import io.ktor.client.request.prepareRequest
import io.ktor.client.request.request
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsBytes
import io.ktor.client.statement.bodyAsChannel
import io.ktor.client.statement.bodyAsText
import io.ktor.client.statement.readRawBytes
import io.ktor.http.ContentType
import io.ktor.http.Headers
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.URLBuilder
import io.ktor.http.content.ByteArrayContent
import io.ktor.http.content.TextContent
import io.ktor.http.encodeURLPathPart
import io.ktor.http.takeFrom
import io.ktor.utils.io.readLine
import kotlin.coroutines.cancellation.CancellationException
import kotlin.time.TimeSource
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import sh.liaison.core.auth.AuthStore
import sh.liaison.core.auth.RefreshOutcome
import sh.liaison.core.auth.Refresher
import sh.liaison.core.contract.ListMailboxTransparentPendingData
import sh.liaison.core.contract.ApplyMailboxTransparentBatchData
import sh.liaison.core.contract.ApplyMailboxTransparentBatchRequest
import sh.liaison.core.contract.ApplyMailboxTransparentFileData
import sh.liaison.core.contract.FinishMailboxTransparentData
import sh.liaison.core.contract.AbortImportUploadData
import sh.liaison.core.contract.AddAiServerRequest
import sh.liaison.core.contract.AddAiServerResponse
import sh.liaison.core.contract.AddContactAddressRequest
import sh.liaison.core.contract.AddContactGroupMembersData
import sh.liaison.core.contract.AddContactGroupMembersRequest
import sh.liaison.core.contract.AddMailboxWrapRequest
import sh.liaison.core.contract.AddMessageReactionRequest
import sh.liaison.core.contract.AddMessageReactionResponse
import sh.liaison.core.contract.AddOpenRouterModelRequest
import sh.liaison.core.contract.AddOpenRouterModelResponse
import sh.liaison.core.contract.AddProjectStatusRequest
import sh.liaison.core.contract.AddTaskChecklistItemsData
import sh.liaison.core.contract.AddTaskChecklistItemsRequest
import sh.liaison.core.contract.AddThreadParticipantRequest
import sh.liaison.core.contract.AddThreadParticipantResponse
import sh.liaison.core.contract.AddToKnowledgeCollectionRequest
import sh.liaison.core.contract.AddTrustedSenderRequest
import sh.liaison.core.contract.AllowMailSenderImagesData
import sh.liaison.core.contract.AllowMailSenderImagesRequest
import sh.liaison.core.contract.AnswerMailboxPlaintextRequestRequest
import sh.liaison.core.contract.AnswerMailboxSearchRequestRequest
import sh.liaison.core.contract.ApplyAppStoreUpgradeRequest
import sh.liaison.core.contract.ArchiveAgentData
import sh.liaison.core.contract.ArmMailboxesResponse
import sh.liaison.core.contract.AssignRoleData
import sh.liaison.core.contract.AssignRoleRequest
import sh.liaison.core.contract.AuthorizeConnectionRequest
import sh.liaison.core.contract.AuthorizeConnectionResponse
import sh.liaison.core.contract.AuthorizeSecretRequestRequest
import sh.liaison.core.contract.AuthorizeSecretRequestResponse
import sh.liaison.core.contract.CancelSecretRequestResponse
import sh.liaison.core.contract.CheckMailComposeData
import sh.liaison.core.contract.CheckMailComposeRequest
import sh.liaison.core.contract.ClaimMailboxClientJobData
import sh.liaison.core.contract.ClaimMailboxClientJobRequest
import sh.liaison.core.contract.CleanDictationRequest
import sh.liaison.core.contract.CleanDictationResponse
import sh.liaison.core.contract.ClearDashboardViewerStateData
import sh.liaison.core.contract.CompleteMailboxClientJobRequest
import sh.liaison.core.contract.CompleteSecretRequestResponse
import sh.liaison.core.contract.ConfirmFileUploadData
import sh.liaison.core.contract.ConfirmFileUploadRequest
import sh.liaison.core.contract.ConfirmPasswordResetRequest
import sh.liaison.core.contract.ConfirmTotpRequest
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.CreateAgentData
import sh.liaison.core.contract.CreateAgentDmData
import sh.liaison.core.contract.CreateAgentDmRequest
import sh.liaison.core.contract.CreateAgentRequest
import sh.liaison.core.contract.CreateCompanyRequest
import sh.liaison.core.contract.CreateCompanyResponse
import sh.liaison.core.contract.CreateContactGroupRequest
import sh.liaison.core.contract.CreateDashboardData
import sh.liaison.core.contract.CreateDashboardRequest
import sh.liaison.core.contract.CreateDashboardTableRequest
import sh.liaison.core.contract.CreateDocumentTemplateRuleRequest
import sh.liaison.core.contract.CreateImportUploadData
import sh.liaison.core.contract.CreateImportUploadRequest
import sh.liaison.core.contract.CreateInviteData
import sh.liaison.core.contract.CreateInviteRequest
import sh.liaison.core.contract.CreateKnowledgeCollectionRequest
import sh.liaison.core.contract.CreateKnowledgeDocumentData
import sh.liaison.core.contract.CreateKnowledgeDocumentRequest
import sh.liaison.core.contract.CreateKnowledgeSourceLinkRequest
import sh.liaison.core.contract.CreateKnowledgeSourceLinkResponse
import sh.liaison.core.contract.CreateKnowledgeSyncedSourceRequest
import sh.liaison.core.contract.CreateKnowledgeSyncedSourceResponse
import sh.liaison.core.contract.CreateKnowledgeTagRequest
import sh.liaison.core.contract.CreateMailDraftRequest
import sh.liaison.core.contract.CreateMcpManagerConnectionRequest
import sh.liaison.core.contract.CreateMcpManagerConnectionResponse
import sh.liaison.core.contract.CreateMemoryRequest
import sh.liaison.core.contract.CreateNodeSessionRequest
import sh.liaison.core.contract.CreateNodeSessionResponse
import sh.liaison.core.contract.CreateProjectData
import sh.liaison.core.contract.CreateProjectDataStatusesItem
import sh.liaison.core.contract.CreateProjectRequest
import sh.liaison.core.contract.CreateRoleData
import sh.liaison.core.contract.CreateRoleRequest
import sh.liaison.core.contract.CreateRoutineData
import sh.liaison.core.contract.CreateRoutineRequest
import sh.liaison.core.contract.CreateSkillData
import sh.liaison.core.contract.CreateSkillRequest
import sh.liaison.core.contract.CreateTaskRequest
import sh.liaison.core.contract.CreateThreadRequest
import sh.liaison.core.contract.CreateThreadResponse
import sh.liaison.core.contract.CreateUploadSessionData
import sh.liaison.core.contract.CreateUploadSessionRequest
import sh.liaison.core.contract.CreateWsTicketData
import sh.liaison.core.contract.DeactivateUserData
import sh.liaison.core.contract.DeactivateUserRequest
import sh.liaison.core.contract.DecideApprovalData
import sh.liaison.core.contract.DecideApprovalRequest
import sh.liaison.core.contract.DecideClientActionRequest
import sh.liaison.core.contract.DecideClientActionResponse
import sh.liaison.core.contract.DecideScopeRequestRequest
import sh.liaison.core.contract.DecideScopeRequestResponse
import sh.liaison.core.contract.DeclineCallData
import sh.liaison.core.contract.DeleteAccountData
import sh.liaison.core.contract.DeleteAccountRequest
import sh.liaison.core.contract.DeleteCompanyData
import sh.liaison.core.contract.DeleteKnowledgeDocumentData
import sh.liaison.core.contract.DeleteKnowledgeSyncedSourceData
import sh.liaison.core.contract.DeleteMcpManagerConnectionResponse
import sh.liaison.core.contract.DeletePushTokenRequest
import sh.liaison.core.contract.DeleteRoleData
import sh.liaison.core.contract.DeleteThreadMessageResponse
import sh.liaison.core.contract.DeleteWorkspaceAndAccountData
import sh.liaison.core.contract.DisableMcpManagerConnectionResponse
import sh.liaison.core.contract.DisableOrgAppResponse
import sh.liaison.core.contract.DiscardBugReportDraftResponse
import sh.liaison.core.contract.DiscardUntouchedKnowledgeDocumentData
import sh.liaison.core.contract.DisconnectConnectionAccountData
import sh.liaison.core.contract.DuplicateDashboardRequest
import sh.liaison.core.contract.EditApprovalPayloadData
import sh.liaison.core.contract.EditApprovalPayloadRequest
import sh.liaison.core.contract.EditThreadMessageRequest
import sh.liaison.core.contract.EditThreadMessageResponse
import sh.liaison.core.contract.EnableMcpManagerConnectionResponse
import sh.liaison.core.contract.EnableOrgAppResponse
import sh.liaison.core.contract.EnableRoutineTemplateRequest
import sh.liaison.core.contract.EnableRoutineTemplateResponse
import sh.liaison.core.contract.EndCallData
import sh.liaison.core.contract.EndPortalAccessData
import sh.liaison.core.contract.EndPortalAccessRequest
import sh.liaison.core.contract.EnrollMailboxKeyringDataWrapsItem
import sh.liaison.core.contract.EnrollMailboxKeyringRequest
import sh.liaison.core.contract.EnrollMailboxKeyringResponse
import sh.liaison.core.contract.Envelope
import sh.liaison.core.contract.ErrorEnvelope
import sh.liaison.core.contract.ErrorEnvelopeError
import sh.liaison.core.contract.ErrorEnvelopeErrorWorkspaceDeletionDeferred
import sh.liaison.core.contract.ErrorEnvelopeErrorWorkspaceDeletionImmediate
import sh.liaison.core.contract.FileBugReportRequest
import sh.liaison.core.contract.FileBugReportResponse
import sh.liaison.core.contract.ForgetAgentConversationRequest
import sh.liaison.core.contract.ForgetAgentConversationResponse
import sh.liaison.core.contract.ForkSkillRequest
import sh.liaison.core.contract.GetAdminUserData
import sh.liaison.core.contract.GetAgentActivityDataItem
import sh.liaison.core.contract.GetAgentData
import sh.liaison.core.contract.GetAgentDefinitionData
import sh.liaison.core.contract.GetAgentKnowledgeDataItem
import sh.liaison.core.contract.GetAgentMemoryFileResponse
import sh.liaison.core.contract.GetAgentMemoryTreeData
import sh.liaison.core.contract.GetAiModelsData
import sh.liaison.core.contract.GetAppSettingsOrgData
import sh.liaison.core.contract.GetAppSettingsSectionsData
import sh.liaison.core.contract.GetAppSkillData
import sh.liaison.core.contract.GetAppStoreInstallPermissionData
import sh.liaison.core.contract.GetApprovalResultData
import sh.liaison.core.contract.GetAssistCapabilitiesResponse
import sh.liaison.core.contract.GetBadgeData
import sh.liaison.core.contract.GetBugReportDraftResponse
import sh.liaison.core.contract.GetBugReportForwardingResponse
import sh.liaison.core.contract.GetCallData
import sh.liaison.core.contract.GetCallSettingsData
import sh.liaison.core.contract.GetCallSummaryData
import sh.liaison.core.contract.GetCallTranscriptData
import sh.liaison.core.contract.GetCallsCapabilityData
import sh.liaison.core.contract.GetClientActionDocumentRequest
import sh.liaison.core.contract.GetClientActionDocumentResponse
import sh.liaison.core.contract.GetClientPolicyData
import sh.liaison.core.contract.GetCompanyActivityData
import sh.liaison.core.contract.GetCompanySharingData
import sh.liaison.core.contract.GetConnectionOAuthClientResponse
import sh.liaison.core.contract.GetConnectionSettingsData
import sh.liaison.core.contract.GetContactSharingData
import sh.liaison.core.contract.GetCreditBalanceData
import sh.liaison.core.contract.GetCreditUsageData
import sh.liaison.core.contract.GetDashboardBlockDataData
import sh.liaison.core.contract.GetDashboardBlockRowsData
import sh.liaison.core.contract.GetDashboardData
import sh.liaison.core.contract.GetDashboardFilterOptionsData
import sh.liaison.core.contract.GetDashboardTableSharingData
import sh.liaison.core.contract.GetDashboardVersionData
import sh.liaison.core.contract.GetDashboardViewerStateData
import sh.liaison.core.contract.GetDealBoardData
import sh.liaison.core.contract.GetDimensionCatalogDataItem
import sh.liaison.core.contract.GetDocumentTemplateData
import sh.liaison.core.contract.GetFileDeliveryResponse
import sh.liaison.core.contract.GetFileDownloadUrlData
import sh.liaison.core.contract.GetFileMetadataData
import sh.liaison.core.contract.GetHistorySettingsData
import sh.liaison.core.contract.GetHomeBriefResponse
import sh.liaison.core.contract.GetImportUploadConfigData
import sh.liaison.core.contract.GetImportUploadData
import sh.liaison.core.contract.GetKnowledgeBacklinksData
import sh.liaison.core.contract.GetKnowledgeDocumentResponse
import sh.liaison.core.contract.GetKnowledgeDocumentSharingData
import sh.liaison.core.contract.GetKnowledgeFolderPageData
import sh.liaison.core.contract.GetKnowledgeFolderPageDataPagesItem
import sh.liaison.core.contract.GetKnowledgeHomeData
import sh.liaison.core.contract.GetKnowledgeSourceLinkData
import sh.liaison.core.contract.GetKnowledgeSourcePolicyData
import sh.liaison.core.contract.GetKnowledgeTreeDataItem
import sh.liaison.core.contract.GetKnowledgeVersionData
import sh.liaison.core.contract.GetLiaisonTeamSettingsResponse
import sh.liaison.core.contract.GetMailAccountSyncStatusData
import sh.liaison.core.contract.GetMailConversationData
import sh.liaison.core.contract.GetMailboxEncryptionSettingsData
import sh.liaison.core.contract.GetMailboxKeyringData
import sh.liaison.core.contract.GetMailboxMigrationStateData
import sh.liaison.core.contract.GetMailboxTransparentProgressData
import sh.liaison.core.contract.GetMailboxWrapBlobData
import sh.liaison.core.contract.GetMcpConnectInfoData
import sh.liaison.core.contract.GetMcpManagerConnectionAccessResponse
import sh.liaison.core.contract.GetMcpManagerConnectionResponse
import sh.liaison.core.contract.GetMcpManagerConnectionUsageResponse
import sh.liaison.core.contract.GetMediaAnalysisSettingsData
import sh.liaison.core.contract.GetMyCallRingData
import sh.liaison.core.contract.GetMyClientActionLinkData
import sh.liaison.core.contract.GetNodeSessionResponse
import sh.liaison.core.contract.GetNotificationConversationsData
import sh.liaison.core.contract.GetNotificationSettingsData
import sh.liaison.core.contract.GetOnCallData
import sh.liaison.core.contract.GetOrgData
import sh.liaison.core.contract.GetOrgExportDownloadData
import sh.liaison.core.contract.GetOrgUsageData
import sh.liaison.core.contract.GetOwnProfileData
import sh.liaison.core.contract.GetPortalSettingsData
import sh.liaison.core.contract.GetPortalSignInData
import sh.liaison.core.contract.GetProjectFieldsData
import sh.liaison.core.contract.GetProjectTimePlanData
import sh.liaison.core.contract.GetRoleData
import sh.liaison.core.contract.GetRoutineRunTranscriptResponse
import sh.liaison.core.contract.GetScopeCatalogDataItem
import sh.liaison.core.contract.GetScopeRequestResponse
import sh.liaison.core.contract.GetSecretRequestResponse
import sh.liaison.core.contract.GetSystemHealthResponse
import sh.liaison.core.contract.GetTaskChecklistData
import sh.liaison.core.contract.GetTaskChecklistDataItemsItem
import sh.liaison.core.contract.GetTaskData
import sh.liaison.core.contract.GetThreadData
import sh.liaison.core.contract.GetThreadsUnreadCountResponse
import sh.liaison.core.contract.GetTranscriptionSettingsData
import sh.liaison.core.contract.GetUserDimensionGrantsData
import sh.liaison.core.contract.GetUserHiddenAppsData
import sh.liaison.core.contract.GetUserPreferencesData
import sh.liaison.core.contract.GetVersionCheckData
import sh.liaison.core.contract.GrantRoleDimensionData
import sh.liaison.core.contract.GrantRoleDimensionRequest
import sh.liaison.core.contract.GrantRoleScopeData
import sh.liaison.core.contract.GrantRoleScopeRequest
import sh.liaison.core.contract.GrantUserDimensionData
import sh.liaison.core.contract.GrantUserDimensionRequest
import sh.liaison.core.contract.GrantUserScopeData
import sh.liaison.core.contract.GrantUserScopeRequest
import sh.liaison.core.contract.InviteCallGuestData
import sh.liaison.core.contract.InviteCallGuestRequest
import sh.liaison.core.contract.InvitePortalPersonData
import sh.liaison.core.contract.InvitePortalPersonRequest
import sh.liaison.core.contract.IssueMailboxVerifyNonceData
import sh.liaison.core.contract.JoinCallData
import sh.liaison.core.contract.JoinCallRequest
import sh.liaison.core.contract.JoinWithInviteRequest
import sh.liaison.core.contract.LeaveCallByBeaconData
import sh.liaison.core.contract.LeaveCallByBeaconRequest
import sh.liaison.core.contract.LeaveCallRequest
import sh.liaison.core.contract.LinkCompanyContactsData
import sh.liaison.core.contract.LinkCompanyContactsRequest
import sh.liaison.core.contract.ListAddonManifestsResponse
import sh.liaison.core.contract.ListAdminUsersDataItemRolesItem
import sh.liaison.core.contract.ListAdminUsersResponse
import sh.liaison.core.contract.ListAgentsDataItem
import sh.liaison.core.contract.ListAiKeysDataItem
import sh.liaison.core.contract.ListAppAdminFeaturesResponse
import sh.liaison.core.contract.ListAppCatalogConnectionsResponse
import sh.liaison.core.contract.ListAppCatalogResponse
import sh.liaison.core.contract.ListAppConnectionViewsResponse
import sh.liaison.core.contract.ListAppDimensionValuesResponse
import sh.liaison.core.contract.ListAppDimensionsResponse
import sh.liaison.core.contract.ListAppSkillsDataItem
import sh.liaison.core.contract.ListAppStoreCatalogData
import sh.liaison.core.contract.ListApprovalsDataItem
import sh.liaison.core.contract.ListAttentionItemsData
import sh.liaison.core.contract.ListAvailableModelsData
import sh.liaison.core.contract.ListBugReportDraftsResponse
import sh.liaison.core.contract.ListCallGuestsDataItem
import sh.liaison.core.contract.ListCompaniesDataItem
import sh.liaison.core.contract.ListCompaniesResponse
import sh.liaison.core.contract.ListCompanyWaitingApprovalsData
import sh.liaison.core.contract.ListConnectionAccountsDataItem
import sh.liaison.core.contract.ListContactAddressesDataItem
import sh.liaison.core.contract.ListContactAddressesResponse
import sh.liaison.core.contract.ListContactGroupMembersDataItem
import sh.liaison.core.contract.ListContactGroupMembersResponse
import sh.liaison.core.contract.ListContactGroupsDataItem
import sh.liaison.core.contract.ListContactsResponse
import sh.liaison.core.contract.ListCreditTransactionsData
import sh.liaison.core.contract.ListDashboardTableChangesData
import sh.liaison.core.contract.ListDashboardTableRowsData
import sh.liaison.core.contract.ListDashboardTablesData
import sh.liaison.core.contract.ListDashboardTablesDataTablesItem
import sh.liaison.core.contract.ListDashboardVersionsData
import sh.liaison.core.contract.ListDashboardsDataItem
import sh.liaison.core.contract.ListDocumentRecordTypesDataItem
import sh.liaison.core.contract.ListDocumentTemplateRulesDataItem
import sh.liaison.core.contract.ListDocumentTemplatesDataItem
import sh.liaison.core.contract.ListEnabledAppFeaturesResponse
import sh.liaison.core.contract.ListExportableAppsResponse
import sh.liaison.core.contract.ListFilesResponse
import sh.liaison.core.contract.ListImportKindsDataItem
import sh.liaison.core.contract.ListImportTransformsDataItem
import sh.liaison.core.contract.ListImportsDataItem
import sh.liaison.core.contract.ListInvolvedTasksData
import sh.liaison.core.contract.ListKnowledgeCollectionsDataItem
import sh.liaison.core.contract.ListKnowledgeDocumentsDataItem
import sh.liaison.core.contract.ListKnowledgeShareMembersDataItem
import sh.liaison.core.contract.ListKnowledgeShareRolesDataItem
import sh.liaison.core.contract.ListKnowledgeSourceKindsDataItem
import sh.liaison.core.contract.ListKnowledgeSyncedSourcesDataItem
import sh.liaison.core.contract.ListKnowledgeTagsDataItem
import sh.liaison.core.contract.ListKnowledgeTrashDataItem
import sh.liaison.core.contract.ListKnowledgeVersionsDataItem
import sh.liaison.core.contract.ListMailAccountAssigneesDataItem
import sh.liaison.core.contract.ListMailAccountsDataItem
import sh.liaison.core.contract.ListMailConversationsDataItem
import sh.liaison.core.contract.ListMailConversationsResponse
import sh.liaison.core.contract.ListMailDraftsDataItem
import sh.liaison.core.contract.ListMailProvidersDataItem
import sh.liaison.core.contract.ListMailboxClientJobsDataItem
import sh.liaison.core.contract.ListMcpClientConnectionsDataItem
import sh.liaison.core.contract.ListMcpManagerConnectionAuditResponse
import sh.liaison.core.contract.ListMcpManagerConnectionToolsResponse
import sh.liaison.core.contract.ListMcpManagerConnectionsResponse
import sh.liaison.core.contract.ListMcpManagerToolPoliciesResponse
import sh.liaison.core.contract.ListMembersResponse
import sh.liaison.core.contract.ListMemoriesDataItem
import sh.liaison.core.contract.ListMessageRepliesResponse
import sh.liaison.core.contract.ListMyNodesResponse
import sh.liaison.core.contract.ListNodeSessionEventsResponse
import sh.liaison.core.contract.ListNodeSessionsResponse
import sh.liaison.core.contract.ListOpenRouterCatalogueResponse
import sh.liaison.core.contract.ListOrgAppsResponse
import sh.liaison.core.contract.ListOrgExportsDataItem
import sh.liaison.core.contract.ListPortalAccessLogDataItem
import sh.liaison.core.contract.ListPortalLogReadersData
import sh.liaison.core.contract.ListPortalPeopleDataItem
import sh.liaison.core.contract.ListPortalSharesDataItem
import sh.liaison.core.contract.ListProjectReleasesDataItem
import sh.liaison.core.contract.ListProjectTasksData
import sh.liaison.core.contract.ListProjectTasksDataItemsItem
import sh.liaison.core.contract.ListProjectsData
import sh.liaison.core.contract.ListRolesDataItem
import sh.liaison.core.contract.ListRoutineEventsDataItem
import sh.liaison.core.contract.ListRoutineRunsResponse
import sh.liaison.core.contract.ListRoutineTemplatesDataItem
import sh.liaison.core.contract.ListRoutinesDataItem
import sh.liaison.core.contract.ListScopeRequestsResponse
import sh.liaison.core.contract.ListSealedMailboxMessagesData
import sh.liaison.core.contract.ListSimilarCompaniesDataItem
import sh.liaison.core.contract.ListSkillsDataItem
import sh.liaison.core.contract.ListSlotPanelsData
import sh.liaison.core.contract.ListSlotPanelsDataPanelsItem
import sh.liaison.core.contract.ListThreadMessagesResponse
import sh.liaison.core.contract.ListThreadsResponse
import sh.liaison.core.contract.ListTrustedSendersDataItem
import sh.liaison.core.contract.LoginRequest
import sh.liaison.core.contract.LogoutData
import sh.liaison.core.contract.LogoutRequest
import sh.liaison.core.contract.MakeMailboxPrivateData
import sh.liaison.core.contract.MarkAttentionReadBulkRequest
import sh.liaison.core.contract.MarkAttentionReadBulkResponse
import sh.liaison.core.contract.MarkAttentionReadRequest
import sh.liaison.core.contract.MarkAttentionUnreadRequest
import sh.liaison.core.contract.MarkAttentionUnreadResponse
import sh.liaison.core.contract.MarkClientActionSeenRequest
import sh.liaison.core.contract.MarkContactAddressStaleRequest
import sh.liaison.core.contract.MarkRepliesReadResponse
import sh.liaison.core.contract.MarkThreadReadRequest
import sh.liaison.core.contract.MarkThreadReadResponse
import sh.liaison.core.contract.MergeContactsData
import sh.liaison.core.contract.MergeContactsRequest
import sh.liaison.core.contract.MergeImportedUserRequest
import sh.liaison.core.contract.MergeImportedUserResponse
import sh.liaison.core.contract.MigrateProjectStatusTasksData
import sh.liaison.core.contract.MigrateProjectStatusTasksRequest
import sh.liaison.core.contract.MoveFilesToParentRequest
import sh.liaison.core.contract.MoveFilesToParentResponse
import sh.liaison.core.contract.MoveKnowledgeDocumentRequest
import sh.liaison.core.contract.MoveTaskRequest
import sh.liaison.core.contract.OpenClientActionResponse
import sh.liaison.core.contract.OpenCompanyDiscussionData
import sh.liaison.core.contract.OpenEntityDiscussionRequest
import sh.liaison.core.contract.PostNotificationReceiptData
import sh.liaison.core.contract.PostNotificationReceiptRequest
import sh.liaison.core.contract.PostThreadMessageData
import sh.liaison.core.contract.PostThreadMessageRequest
import sh.liaison.core.contract.PreviewBugReportForwardRequest
import sh.liaison.core.contract.PreviewBugReportForwardResponse
import sh.liaison.core.contract.PreviewDocumentTemplateData
import sh.liaison.core.contract.PreviewDocumentTemplateRequest
import sh.liaison.core.contract.PreviewImportData
import sh.liaison.core.contract.PreviewImportRequest
import sh.liaison.core.contract.PreviewPortalPersonData
import sh.liaison.core.contract.PrintRecordDocumentsData
import sh.liaison.core.contract.PrintRecordDocumentsRequest
import sh.liaison.core.contract.ProbeMcpServerRequest
import sh.liaison.core.contract.ProbeMcpServerResponse
import sh.liaison.core.contract.ProofreadTextRequest
import sh.liaison.core.contract.ProofreadTextResponse
import sh.liaison.core.contract.ReactivateUserData
import sh.liaison.core.contract.ReconcileConnectionResponse
import sh.liaison.core.contract.RecordMailboxIntegrityAlarmClearedData
import sh.liaison.core.contract.RecordMailboxIntegrityAlarmClearedRequest
import sh.liaison.core.contract.RedeemConnectionHandoffRequest
import sh.liaison.core.contract.RedeemConnectionHandoffResponse
import sh.liaison.core.contract.RedeemMcpManagerOAuthHandoffRequest
import sh.liaison.core.contract.RedeemMcpManagerOAuthHandoffResponse
import sh.liaison.core.contract.RefreshSessionData
import sh.liaison.core.contract.RefreshSessionRequest
import sh.liaison.core.contract.RegisterPushTokenData
import sh.liaison.core.contract.RegisterPushTokenRequest
import sh.liaison.core.contract.RemoveAgentAvatarResponse
import sh.liaison.core.contract.RemoveFromKnowledgeCollectionData
import sh.liaison.core.contract.RemoveFromKnowledgeCollectionRequest
import sh.liaison.core.contract.RemoveGoogleIntegrationData
import sh.liaison.core.contract.RemoveMessageReactionResponse
import sh.liaison.core.contract.RemoveOrgAppResponse
import sh.liaison.core.contract.RemovePortalPersonData
import sh.liaison.core.contract.RemoveRoleMemberData
import sh.liaison.core.contract.RemoveTaskChecklistItemData
import sh.liaison.core.contract.RemoveThreadParticipantResponse
import sh.liaison.core.contract.RenameAdminUserRequest
import sh.liaison.core.contract.RenameAdminUserResponse
import sh.liaison.core.contract.RenameContactGroupRequest
import sh.liaison.core.contract.ReorderProjectStatusesRequest
import sh.liaison.core.contract.RequestClientActionHelpRequest
import sh.liaison.core.contract.RequestClientActionHelpResponse
import sh.liaison.core.contract.RequestFileUploadData
import sh.liaison.core.contract.RequestFileUploadRequest
import sh.liaison.core.contract.RequestMagicLinkData
import sh.liaison.core.contract.RequestMagicLinkRequest
import sh.liaison.core.contract.RequestPasswordResetRequest
import sh.liaison.core.contract.RequestStepUpCodeData
import sh.liaison.core.contract.RequestStepUpCodeRequest
import sh.liaison.core.contract.ResetMailboxData
import sh.liaison.core.contract.ResetMailboxRequest
import sh.liaison.core.contract.ResetPortalPersonTotpData
import sh.liaison.core.contract.ResolveContactRequest
import sh.liaison.core.contract.ResolveKnowledgePagesRequest
import sh.liaison.core.contract.RestoreKnowledgeVersionRequest
import sh.liaison.core.contract.RestorePortalAccessData
import sh.liaison.core.contract.RevalidateAiKeyResponse
import sh.liaison.core.contract.RevokeComputerData
import sh.liaison.core.contract.RevokeMcpClientConnectionData
import sh.liaison.core.contract.RevokeUserDimensionData
import sh.liaison.core.contract.RingCallMembersData
import sh.liaison.core.contract.RingCallMembersRequest
import sh.liaison.core.contract.RouteAuth
import sh.liaison.core.contract.RouteSpec
import sh.liaison.core.contract.Routes
import sh.liaison.core.contract.RunAppSettingsToolRequest
import sh.liaison.core.contract.RunKnowledgeSyncedSourceNowResponse
import sh.liaison.core.contract.RunMailboxJobTurnRequest
import sh.liaison.core.contract.RunRoutineNowRequest
import sh.liaison.core.contract.RunRoutineNowResponse
import sh.liaison.core.contract.SaveAiKeyRequest
import sh.liaison.core.contract.SaveAiKeyResponse
import sh.liaison.core.contract.SaveConnectionCredentialsData
import sh.liaison.core.contract.SaveConnectionCredentialsRequest
import sh.liaison.core.contract.SaveUnappliedKnowledgeVersionRequest
import sh.liaison.core.contract.SearchAgentMemoryResponse
import sh.liaison.core.contract.SearchAgentsData
import sh.liaison.core.contract.SearchAllResponse
import sh.liaison.core.contract.SearchDashboardTableLinksData
import sh.liaison.core.contract.SearchKnowledgeData
import sh.liaison.core.contract.SearchKnowledgeRequest
import sh.liaison.core.contract.SearchMailConversationsRequest
import sh.liaison.core.contract.SearchMentionsResponse
import sh.liaison.core.contract.SearchPageResponse
import sh.liaison.core.contract.SendBugReportDraftRequest
import sh.liaison.core.contract.SendBugReportDraftResponse
import sh.liaison.core.contract.SendClientActionCodeRequest
import sh.liaison.core.contract.SendClientActionCodeResponse
import sh.liaison.core.contract.SendMailDraftData
import sh.liaison.core.contract.SendMailDraftRequest
import sh.liaison.core.contract.SendNodeSessionCommandRequest
import sh.liaison.core.contract.SendNodeSessionCommandResponse
import sh.liaison.core.contract.SetAgentAvatarResponse
import sh.liaison.core.contract.SetAppStoreOutboundRequest
import sh.liaison.core.contract.SetAppStoreUiApprovalData
import sh.liaison.core.contract.SetAppStoreUiApprovalRequest
import sh.liaison.core.contract.SetCompanySharingRequest
import sh.liaison.core.contract.SetConnectionOAuthClientRequest
import sh.liaison.core.contract.SetConnectionOAuthClientResponse
import sh.liaison.core.contract.SetContactSharingRequest
import sh.liaison.core.contract.SetDashboardSharingRequest
import sh.liaison.core.contract.SetDashboardTableSharingRequest
import sh.liaison.core.contract.SetDashboardViewerStateRequest
import sh.liaison.core.contract.SetHistorySettingsRequest
import sh.liaison.core.contract.SetKnowledgeDocumentSharingRequest
import sh.liaison.core.contract.SetLiaisonTeamSettingsRequest
import sh.liaison.core.contract.SetLiaisonTeamSettingsResponse
import sh.liaison.core.contract.SetMailAccountVisibilityData
import sh.liaison.core.contract.SetMailAccountVisibilityRequest
import sh.liaison.core.contract.SetMailProviderEnabledRequest
import sh.liaison.core.contract.SetMailboxEncryptionPolicyData
import sh.liaison.core.contract.SetMailboxEncryptionPolicyRequest
import sh.liaison.core.contract.SetMailboxEncryptionPreferenceRequest
import sh.liaison.core.contract.SetMcpManagerConnectionAccessRequest
import sh.liaison.core.contract.SetMcpManagerConnectionAccessResponse
import sh.liaison.core.contract.SetMcpManagerToolPoliciesRequest
import sh.liaison.core.contract.SetMcpManagerToolPoliciesResponse
import sh.liaison.core.contract.SetMcpManagerToolPolicyRequest
import sh.liaison.core.contract.SetMcpManagerToolPolicyResponse
import sh.liaison.core.contract.SetMediaAnalysisSettingsRequest
import sh.liaison.core.contract.SetOnCallRequest
import sh.liaison.core.contract.SetOrgAppAccessRequest
import sh.liaison.core.contract.SetOrgAppAccessResponse
import sh.liaison.core.contract.SetOwnHiddenAppsData
import sh.liaison.core.contract.SetOwnHiddenAppsRequest
import sh.liaison.core.contract.SetPortalSettingsRequest
import sh.liaison.core.contract.SetPortalShareData
import sh.liaison.core.contract.SetPortalShareRequest
import sh.liaison.core.contract.SetPortalSignInRequest
import sh.liaison.core.contract.SetProjectFieldsRequest
import sh.liaison.core.contract.SetProjectValidationLevelsData
import sh.liaison.core.contract.SetProjectValidationLevelsRequest
import sh.liaison.core.contract.SetTaskChecklistValidationsRequest
import sh.liaison.core.contract.SetTranscriptionModelRequest
import sh.liaison.core.contract.SetUserHiddenAppsRequest
import sh.liaison.core.contract.SetupTotpData
import sh.liaison.core.contract.SetupTotpRequest
import sh.liaison.core.contract.ShareCallSummaryData
import sh.liaison.core.contract.ShowPortalPersonWholeCompanyData
import sh.liaison.core.contract.SignImportUploadPartsData
import sh.liaison.core.contract.SignImportUploadPartsRequest
import sh.liaison.core.contract.StartCallData
import sh.liaison.core.contract.StartCallRequest
import sh.liaison.core.contract.StartImportPreviewData
import sh.liaison.core.contract.StartImportRequest
import sh.liaison.core.contract.StartKnowledgeFolderPageData
import sh.liaison.core.contract.StartKnowledgeFolderPageRequest
import sh.liaison.core.contract.StartMailboxTransparentRequest
import sh.liaison.core.contract.StartMcpManagerOAuthRequest
import sh.liaison.core.contract.StartMcpManagerOAuthResponse
import sh.liaison.core.contract.StartOrgExportData
import sh.liaison.core.contract.StopCallTranscriptionRequest
import sh.liaison.core.contract.SubmitSecretRequestRequest
import sh.liaison.core.contract.SubmitSecretRequestResponse
import sh.liaison.core.contract.SyncBadgeData
import sh.liaison.core.contract.SyncBadgeRequest
import sh.liaison.core.contract.SyncMailAccountData
import sh.liaison.core.contract.TestMcpManagerConnectionResponse
import sh.liaison.core.contract.ToggleAppSkillData
import sh.liaison.core.contract.ToggleAppSkillRequest
import sh.liaison.core.contract.TranscribeAudioResponse
import sh.liaison.core.contract.UndoDashboardTableChangeData
import sh.liaison.core.contract.UndoImportData
import sh.liaison.core.contract.UnlinkCompanyContactsData
import sh.liaison.core.contract.UpdateAgentMemoryFileRequest
import sh.liaison.core.contract.UpdateAgentMemoryFileResponse
import sh.liaison.core.contract.UpdateAgentRequest
import sh.liaison.core.contract.UpdateAiModelsData
import sh.liaison.core.contract.UpdateAiModelsRequest
import sh.liaison.core.contract.UpdateCallSettingsRequest
import sh.liaison.core.contract.UpdateCompanyRequest
import sh.liaison.core.contract.UpdateCompanyResponse
import sh.liaison.core.contract.UpdateContactAddressRequest
import sh.liaison.core.contract.UpdateContactRequest
import sh.liaison.core.contract.UpdateDashboardRequest
import sh.liaison.core.contract.UpdateDashboardTableRequest
import sh.liaison.core.contract.UpdateDocumentTemplateRuleRequest
import sh.liaison.core.contract.UpdateKnowledgeCollectionRequest
import sh.liaison.core.contract.UpdateKnowledgeDocumentRequest
import sh.liaison.core.contract.UpdateKnowledgeSyncedSourceRequest
import sh.liaison.core.contract.UpdateMailConversationData
import sh.liaison.core.contract.UpdateMailConversationRequest
import sh.liaison.core.contract.UpdateMailDraftRequest
import sh.liaison.core.contract.UpdateMcpManagerConnectionRequest
import sh.liaison.core.contract.UpdateMcpManagerConnectionResponse
import sh.liaison.core.contract.UpdateMemoryRequest
import sh.liaison.core.contract.UpdateNotificationSettingsRequest
import sh.liaison.core.contract.UpdateOrgRequest
import sh.liaison.core.contract.UpdateOrgResponse
import sh.liaison.core.contract.UpdateProjectRequest
import sh.liaison.core.contract.UpdateProjectStatusRequest
import sh.liaison.core.contract.UpdateRoutineRequest
import sh.liaison.core.contract.UpdateSkillRequest
import sh.liaison.core.contract.UpdateTaskChecklistItemRequest
import sh.liaison.core.contract.UpdateTaskRequest
import sh.liaison.core.contract.UpdateThreadStateRequest
import sh.liaison.core.contract.UpdateThreadStateResponse
import sh.liaison.core.contract.UploadCallChunkData
import sh.liaison.core.contract.ValidateInviteData
import sh.liaison.core.contract.VerifyClientActionCodeRequest
import sh.liaison.core.contract.VerifyContactAddressRequest
import sh.liaison.core.contract.VerifyKnowledgeDocumentRequest
import sh.liaison.core.contract.VerifyMagicLinkRequest
import sh.liaison.core.contract.VerifyTotpRequest
import sh.liaison.core.contract.WithdrawCallGuestData
import sh.liaison.core.contract.WriteDashboardTableRowsData
import sh.liaison.core.contract.WriteDashboardTableRowsRequest
import sh.liaison.core.log.LogLevel
import sh.liaison.core.log.Logger
import sh.liaison.core.log.NoopLogger
import sh.liaison.core.log.TraceId
import sh.liaison.core.platform.ClientInfo
import sh.liaison.core.platform.platformHttpEngine
import sh.liaison.core.realtime.KtorWsTransport
import sh.liaison.core.realtime.WsTransport
import sh.liaison.core.server.ServerOrigin

/** How the core handles a 429 by itself. */
data class RetryPolicy(
    /** A `Retry-After` up to this long is waited out once, then the call retried. */
    val maxAutoRetryAfterSeconds: Long = 10,
    /** The wait when a 429 names none. */
    val defaultRetryAfterSeconds: Long = 1,
)

/** A 426 the server answered: the app shows "Update required" until it is updated. */
data class ClientUpdateRequired(val minimum: String?, val message: String)

/**
 * A managed workspace suspended or closed for billing (web `lib/org-suspended.ts`): the
 * server refused this org's credentials with 403 `org_suspended`. [accessUntil] (ISO
 * time; admins may still export until then, null once closed) and [contact] (the billing
 * contact the control plane pushed) come from the refusal; the app holds neither.
 */
data class OrgSuspension(val accessUntil: String?, val contact: String?)

/** One server-sent event: its `event:` name and its `data:` text (JSON for the turn events). */
data class SseEvent(val event: String, val data: String)

/**
 * The typed client of one Liaison server (spec Components, S10, S11, S31): one call per
 * contract route (`contract/Routes.kt`).
 *
 * Every request carries `X-Liaison-Native: 1` (native token mode: no Origin, no
 * Sec-Fetch headers, no cookie, ever), `X-Liaison-Client: <platform>/<semver>`, a constant
 * `User-Agent: Liaison/<v> (<platform>)` and `X-Request-Id: <traceId>`. Every call takes a
 * [traceId] (fresh by default): it goes in `X-Request-Id`, in every [Logger] line of the
 * call, and in any [ApiError] it throws, so the app logs the same id it passed.
 *
 * Bearer routes: a 401 runs one single-flight refresh ([AuthStore]) and retries once. 426
 * throws [ApiError.ClientUpdateRequired] and sets [clientUpdateRequired]. 429 waits out a
 * short `Retry-After` once ([RetryPolicy]), else throws [ApiError.RateLimited]. No answer
 * throws [ApiError.Offline]; any other failure [ApiError.Http] from the error envelope.
 */
class LiaisonApi(
    val server: ServerOrigin,
    private val client: ClientInfo,
    val auth: AuthStore,
    private val logger: Logger = NoopLogger,
    engine: HttpClientEngine = platformHttpEngine(),
    private val retryPolicy: RetryPolicy = RetryPolicy(),
) {
    /** No cookie plugin, no redirects (a redirect would carry the bearer elsewhere). */
    internal val http: HttpClient =
        HttpClient(engine) {
            expectSuccess = false
            followRedirects = false
            install(HttpTimeout) {
                connectTimeoutMillis = 15_000
                requestTimeoutMillis = 30_000
                socketTimeoutMillis = 30_000
            }
            // The realtime socket (webSocketTransport): its liveness is the app-level ping
            // of RealtimeClient, so the plugin's own ping stays off.
            install(WebSockets)
        }

    private val updateRequired = MutableStateFlow<ClientUpdateRequired?>(null)

    /** Set by the first 426 from this server; the app shows the update screen while it is set. */
    val clientUpdateRequired: StateFlow<ClientUpdateRequired?> = updateRequired.asStateFlow()

    private val suspension = MutableStateFlow<OrgSuspension?>(null)

    /**
     * Set by the first 403 `org_suspended` from this server (a REST call or the token
     * refresh); the app shows the suspended screen while it is set. [clearOrgSuspension]
     * lets a retry ask again.
     */
    val orgSuspended: StateFlow<OrgSuspension?> = suspension.asStateFlow()

    /** Forget the suspension so the next call asks the server again (Retry on the screen). */
    fun clearOrgSuspension() {
        suspension.value = null
    }

    private val refresher = Refresher { refreshToken, traceId -> presentRefreshToken(refreshToken, traceId) }

    // ---- client policy, profile ------------------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getClientPolicy(traceId: String = TraceId.next()): GetClientPolicyData =
        data(send(Routes.getClientPolicy, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getOwnProfile(traceId: String = TraceId.next()): GetOwnProfileData =
        data(send(Routes.getOwnProfile, traceId = traceId))

    // ---- auth (sign-in flows wrap these: auth/SignIn.kt) -------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun requestMagicLink(body: RequestMagicLinkRequest, traceId: String = TraceId.next()): RequestMagicLinkData =
        data(send(Routes.requestMagicLink, body = encode(body), traceId = traceId))

    /** The raw `data`: one of session / TOTP / confirm, parsed by [sh.liaison.core.auth.SignIn]. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun verifyMagicLink(body: VerifyMagicLinkRequest, traceId: String = TraceId.next()): JsonElement =
        data(send(Routes.verifyMagicLink, body = encode(body), traceId = traceId))

    /** The raw `data`: a session or TOTP required, parsed by [sh.liaison.core.auth.SignIn]. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun login(body: LoginRequest, traceId: String = TraceId.next()): JsonElement =
        data(send(Routes.login, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun verifyTotp(body: VerifyTotpRequest, traceId: String = TraceId.next()): RefreshSessionData =
        data(send(Routes.verifyTotp, body = encode(body), traceId = traceId))

    /** Rotates [RefreshSessionRequest.refreshToken] (the session flow is [AuthStore]'s; see [refresher]). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun refreshSession(body: RefreshSessionRequest, traceId: String = TraceId.next()): RefreshSessionData =
        data(send(Routes.refreshSession, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun logout(body: LogoutRequest, traceId: String = TraceId.next()): LogoutData =
        data(send(Routes.logout, body = encode(body), traceId = traceId))

    // ---- account (S15: deletion behind an emailed step-up code) -------------------------

    /** Emails the 6-digit code a sensitive action asks for (`purpose`: account_delete). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun requestStepUpCode(body: RequestStepUpCodeRequest, traceId: String = TraceId.next()): RequestStepUpCodeData =
        data(send(Routes.requestStepUpCode, body = encode(body), traceId = traceId))

    /** 409 `LAST_ADMIN` / `SOLE_MEMBER` throw as [ApiError.Http] with that code. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteAccount(body: DeleteAccountRequest, traceId: String = TraceId.next()): DeleteAccountData =
        data(send(Routes.deleteAccount, body = encode(body), traceId = traceId))

    /** The sole member's workspace and account: closed (Cloud, deleted later) or deleting now. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteWorkspaceAndAccount(body: DeleteAccountRequest, traceId: String = TraceId.next()): DeleteWorkspaceAndAccountData =
        data(send(Routes.deleteWorkspaceAndAccount, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createWsTicket(traceId: String = TraceId.next()): CreateWsTicketData =
        data(send(Routes.createWsTicket, traceId = traceId))

    // ---- threads -----------------------------------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listThreads(
        limit: Int? = null,
        cursor: String? = null,
        archived: Boolean? = null,
        traceId: String = TraceId.next(),
    ): ListThreadsResponse =
        decode(
            send(
                Routes.listThreads,
                query = query("limit" to limit, "cursor" to cursor, "archived" to archived),
                traceId = traceId,
            ),
        )

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getThread(threadId: String, traceId: String = TraceId.next()): GetThreadData =
        data(send(Routes.getThread, path = mapOf("threadId" to threadId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listThreadMessages(
        threadId: String,
        limit: Int? = null,
        before: String? = null,
        after: String? = null,
        traceId: String = TraceId.next(),
    ): ListThreadMessagesResponse =
        decode(
            send(
                Routes.listThreadMessages,
                path = mapOf("threadId" to threadId),
                query = query("limit" to limit, "before" to before, "after" to after),
                traceId = traceId,
            ),
        )

    @Throws(ApiError::class, CancellationException::class)
    suspend fun postThreadMessage(
        threadId: String,
        body: PostThreadMessageRequest,
        traceId: String = TraceId.next(),
    ): PostThreadMessageData =
        data(send(Routes.postThreadMessage, path = mapOf("threadId" to threadId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createAgentDm(body: CreateAgentDmRequest, traceId: String = TraceId.next()): CreateAgentDmData =
        data(send(Routes.createAgentDm, body = encode(body), traceId = traceId))

    // ---- agent stream ------------------------------------------------------------------

    /** The thread's in-flight agent runs (snapshot + seq), raw: the realtime reducer reads it. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun getAgentStreamState(threadId: String, traceId: String = TraceId.next()): JsonElement =
        data(send(Routes.getAgentStreamState, path = mapOf("threadId" to threadId), traceId = traceId))

    /**
     * Re-attaches to a turn (server-sent events: attached, text-delta, rewind, done, error,
     * restart). The flow ends when the server closes the stream; collecting it again
     * re-attaches. Errors before the stream opens throw as for any call.
     */
    fun followAgentTurn(turnId: String, traceId: String = TraceId.next()): Flow<SseEvent> =
        eventStream(Routes.followAgentTurn, mapOf("turnId" to turnId), null, traceId)

    /**
     * Runs one server-side turn for a drained mailbox client job (`POST /api/agent/chat`)
     * and streams it: message-start, text-delta, ..., then done, error or restart. The
     * prompt is envelope only; the mail text reaches the turn through the decrypt
     * answer bound to [RunMailboxJobTurnRequest.turnNonce].
     */
    fun runMailboxJobTurn(body: RunMailboxJobTurnRequest, traceId: String = TraceId.next()): Flow<SseEvent> =
        eventStream(Routes.runMailboxJobTurn, emptyMap(), encode(body), traceId)

    private fun eventStream(route: RouteSpec, path: Map<String, String>, body: JsonElement?, traceId: String): Flow<SseEvent> =
        // channelFlow: the engine reads the body on its own dispatcher (Dispatchers.IO on
        // iOS), which a plain flow may not emit from; and a collector's own failure stays
        // the collector's (P1C-7), never wrapped as Offline here.
        channelFlow {
            val url = url(route, path, emptyList())
            var bearer = auth.accessToken(refresher, traceId)
            var refreshed = false
            while (true) {
                logger.log(LogLevel.DEBUG, "→ ${route.method} ${route.path}", traceId)
                val retry = try {
                    http.prepareRequest(url) {
                        build(route, bearer, body, null, traceId)
                        header(HttpHeaders.Accept, "text/event-stream")
                        timeout {
                            requestTimeoutMillis = HttpTimeoutInfinite
                            socketTimeoutMillis = HttpTimeoutInfinite
                        }
                    }.execute { response ->
                        val status = response.status.value
                        if (status == 401 && !refreshed) return@execute true
                        if (status !in route.successStatuses) fail(route, response, traceId)
                        val channel = response.bodyAsChannel()
                        val parser = SseParser()
                        while (true) {
                            val line = channel.readLine() ?: break
                            parser.line(line)?.let { send(it) }
                        }
                        parser.end()?.let { send(it) }
                        false
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: ApiError) {
                    throw e
                } catch (e: Throwable) {
                    throw ApiError.Offline(traceId, e)
                }
                if (!retry) return@channelFlow
                refreshed = true
                bearer = auth.refreshAfterRejected(bearer, refresher, traceId)
            }
        }

    // ---- attention, approvals ----------------------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listAttentionItems(traceId: String = TraceId.next()): ListAttentionItemsData =
        data(send(Routes.listAttentionItems, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun markAttentionRead(body: MarkAttentionReadRequest, traceId: String = TraceId.next()) {
        send(Routes.markAttentionRead, body = encode(body), traceId = traceId)
    }

    /** Approvals by one mode (the route's summary): pass the query of that mode. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun listApprovals(query: ApprovalsQuery, traceId: String = TraceId.next()): List<ListApprovalsDataItem> =
        data(send(Routes.listApprovals, query = query.toQuery(), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getApproval(id: String, traceId: String = TraceId.next()): ListApprovalsDataItem =
        data(send(Routes.getApproval, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun decideApproval(id: String, body: DecideApprovalRequest, traceId: String = TraceId.next()): DecideApprovalData =
        data(send(Routes.decideApproval, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun editApprovalPayload(
        id: String,
        body: EditApprovalPayloadRequest,
        traceId: String = TraceId.next(),
    ): EditApprovalPayloadData =
        data(send(Routes.editApprovalPayload, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getApprovalResult(id: String, traceId: String = TraceId.next()): GetApprovalResultData =
        data(send(Routes.getApprovalResult, path = mapOf("id" to id), traceId = traceId))

    // ---- files -------------------------------------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun requestFileUpload(body: RequestFileUploadRequest, traceId: String = TraceId.next()): RequestFileUploadData =
        data(send(Routes.requestFileUpload, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun confirmFileUpload(body: ConfirmFileUploadRequest, traceId: String = TraceId.next()): ConfirmFileUploadData =
        data(send(Routes.confirmFileUpload, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createUploadSession(body: CreateUploadSessionRequest, traceId: String = TraceId.next()): CreateUploadSessionData =
        data(send(Routes.createUploadSession, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getFileDownloadUrl(id: String, traceId: String = TraceId.next()): GetFileDownloadUrlData =
        data(send(Routes.getFileDownloadUrl, path = mapOf("id" to id), traceId = traceId))

    /** Deletes a file; its uploader may always drop one still staged on an upload session. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteFile(id: String, traceId: String = TraceId.next()) {
        send(Routes.deleteFile, path = mapOf("id" to id), traceId = traceId)
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getFileMetadata(id: String, traceId: String = TraceId.next()): GetFileMetadataData =
        data(send(Routes.getFileMetadata, path = mapOf("id" to id), traceId = traceId))

    // ---- push --------------------------------------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun registerPushToken(body: RegisterPushTokenRequest, traceId: String = TraceId.next()): RegisterPushTokenData =
        data(send(Routes.registerPushToken, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deletePushToken(body: DeletePushTokenRequest, traceId: String = TraceId.next()) {
        send(Routes.deletePushToken, body = encode(body), traceId = traceId)
    }

    /** After a local sign-out: stops pushes to this device with its receipt credential (no session needed). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun unregisterPushDevice(receiptCredential: String, traceId: String = TraceId.next()) {
        send(Routes.unregisterPushDevice, receipt = receiptCredential, traceId = traceId)
    }

    // ---- notifications: receipts and badge ---------------------------------------------

    /**
     * What became of one push on this device, with its receipt credential (no session:
     * the notification extension or a cold start posts it). 404: no delivery to this device.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun postNotificationReceipt(
        receiptCredential: String,
        body: PostNotificationReceiptRequest,
        traceId: String = TraceId.next(),
    ): PostNotificationReceiptData =
        data(send(Routes.postNotificationReceipt, body = encode(body), receipt = receiptCredential, traceId = traceId))

    /** The app icon's count. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun getBadge(traceId: String = TraceId.next()): GetBadgeData =
        data(send(Routes.getBadge, traceId = traceId))

    /** The count plus which of [SyncBadgeRequest.settle] are now read or resolved (withdraw those). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun syncBadge(body: SyncBadgeRequest, traceId: String = TraceId.next()): SyncBadgeData =
        data(send(Routes.syncBadge, body = encode(body), traceId = traceId))

    // ---- conversations: threads, messages, people (P3) -----------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createThread(
        body: CreateThreadRequest,
        traceId: String = TraceId.next(),
    ): CreateThreadResponse =
        decode(send(Routes.createThread, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getThreadsUnreadCount(
        traceId: String = TraceId.next(),
    ): GetThreadsUnreadCountResponse =
        decode(send(Routes.getThreadsUnreadCount, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun editThreadMessage(
        threadId: String,
        messageId: String,
        body: EditThreadMessageRequest,
        traceId: String = TraceId.next(),
    ): EditThreadMessageResponse =
        decode(send(Routes.editThreadMessage, path = mapOf("threadId" to threadId, "messageId" to messageId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteThreadMessage(
        threadId: String,
        messageId: String,
        traceId: String = TraceId.next(),
    ): DeleteThreadMessageResponse =
        decode(send(Routes.deleteThreadMessage, path = mapOf("threadId" to threadId, "messageId" to messageId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun addMessageReaction(
        threadId: String,
        messageId: String,
        body: AddMessageReactionRequest,
        traceId: String = TraceId.next(),
    ): AddMessageReactionResponse =
        decode(send(Routes.addMessageReaction, path = mapOf("threadId" to threadId, "messageId" to messageId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun removeMessageReaction(
        threadId: String,
        messageId: String,
        emoji: String,
        traceId: String = TraceId.next(),
    ): RemoveMessageReactionResponse =
        decode(send(Routes.removeMessageReaction, path = mapOf("threadId" to threadId, "messageId" to messageId, "emoji" to emoji), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listMessageReplies(
        threadId: String,
        messageId: String,
        limit: Int? = null,
        before: String? = null,
        after: String? = null,
        traceId: String = TraceId.next(),
    ): ListMessageRepliesResponse =
        decode(send(Routes.listMessageReplies, path = mapOf("threadId" to threadId, "messageId" to messageId), query = query("limit" to limit, "before" to before, "after" to after), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun markRepliesRead(
        threadId: String,
        messageId: String,
        traceId: String = TraceId.next(),
    ): MarkRepliesReadResponse =
        decode(send(Routes.markRepliesRead, path = mapOf("threadId" to threadId, "messageId" to messageId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun addThreadParticipant(
        threadId: String,
        body: AddThreadParticipantRequest,
        traceId: String = TraceId.next(),
    ): AddThreadParticipantResponse =
        decode(send(Routes.addThreadParticipant, path = mapOf("threadId" to threadId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun removeThreadParticipant(
        threadId: String,
        userId: String,
        traceId: String = TraceId.next(),
    ): RemoveThreadParticipantResponse =
        decode(send(Routes.removeThreadParticipant, path = mapOf("threadId" to threadId, "userId" to userId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun markThreadRead(
        threadId: String,
        body: MarkThreadReadRequest,
        traceId: String = TraceId.next(),
    ): MarkThreadReadResponse =
        decode(send(Routes.markThreadRead, path = mapOf("threadId" to threadId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateThreadState(
        threadId: String,
        body: UpdateThreadStateRequest,
        traceId: String = TraceId.next(),
    ): UpdateThreadStateResponse =
        decode(send(Routes.updateThreadState, path = mapOf("threadId" to threadId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun searchMentions(
        q: String,
        type: String? = null,
        limit: Int? = null,
        traceId: String = TraceId.next(),
    ): SearchMentionsResponse =
        decode(send(Routes.searchMentions, query = query("q" to q, "type" to type, "limit" to limit), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listMembers(
        q: String? = null,
        limit: Int? = null,
        /** Only these members (a screen resolving the names it shows, past the first page). */
        ids: List<String>? = null,
        traceId: String = TraceId.next(),
    ): ListMembersResponse =
        decode(send(Routes.listMembers, query = query("q" to q, "limit" to limit, "ids" to ids?.takeIf { it.isNotEmpty() }?.joinToString(",")), traceId = traceId))

    // ---- search ------------------------------------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun searchAll(
        q: String,
        limit: Int? = null,
        traceId: String = TraceId.next(),
    ): SearchAllResponse =
        decode(send(Routes.searchAll, query = query("q" to q, "limit" to limit), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun searchPage(
        q: String,
        limit: Int? = null,
        offset: Int? = null,
        app: String? = null,
        entityType: String? = null,
        traceId: String = TraceId.next(),
    ): SearchPageResponse =
        decode(send(Routes.searchPage, query = query("q" to q, "limit" to limit, "offset" to offset, "app" to app, "entityType" to entityType), traceId = traceId))

    // ---- attention (bulk) --------------------------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun markAttentionReadBulk(
        body: MarkAttentionReadBulkRequest,
        traceId: String = TraceId.next(),
    ): MarkAttentionReadBulkResponse =
        decode(send(Routes.markAttentionReadBulk, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun markAttentionUnread(
        body: MarkAttentionUnreadRequest,
        traceId: String = TraceId.next(),
    ): MarkAttentionUnreadResponse =
        decode(send(Routes.markAttentionUnread, body = encode(body), traceId = traceId))

    // ---- sessions on the owner's computers ----------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listNodeSessions(
        group: String,
        cursor: String? = null,
        traceId: String = TraceId.next(),
    ): ListNodeSessionsResponse =
        decode(send(Routes.listNodeSessions, query = query("group" to group, "v" to "2", "cursor" to cursor), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getNodeSession(
        id: String,
        traceId: String = TraceId.next(),
    ): GetNodeSessionResponse =
        decode(send(Routes.getNodeSession, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listNodeSessionEvents(
        id: String,
        after: Int? = null,
        before: Int? = null,
        limit: Int? = null,
        scope: String? = null,
        parent: String? = null,
        traceId: String = TraceId.next(),
    ): ListNodeSessionEventsResponse =
        decode(send(Routes.listNodeSessionEvents, path = mapOf("id" to id), query = query("after" to after, "before" to before, "limit" to limit, "scope" to scope, "parent" to parent), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun sendNodeSessionCommand(
        id: String,
        body: SendNodeSessionCommandRequest,
        traceId: String = TraceId.next(),
    ): SendNodeSessionCommandResponse =
        decode(send(Routes.sendNodeSessionCommand, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    /** Starts a session on one of the caller's computers (a refusal names why: `no_node`, `model_unavailable`, ...). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun createNodeSession(
        body: CreateNodeSessionRequest,
        traceId: String = TraceId.next(),
    ): CreateNodeSessionResponse =
        decode(send(Routes.createNodeSession, body = encode(body), traceId = traceId))

    /** The caller's own computers: online or not, and the folders and models each offers a new session. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun listMyNodes(
        traceId: String = TraceId.next(),
    ): ListMyNodesResponse =
        decode(send(Routes.listMyNodes, traceId = traceId))

    // ---- bug reports ---------------------------------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun fileBugReport(
        body: FileBugReportRequest,
        traceId: String = TraceId.next(),
    ): FileBugReportResponse =
        decode(send(Routes.fileBugReport, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getBugReportForwarding(
        traceId: String = TraceId.next(),
    ): GetBugReportForwardingResponse =
        decode(send(Routes.getBugReportForwarding, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun previewBugReportForward(
        body: PreviewBugReportForwardRequest,
        traceId: String = TraceId.next(),
    ): PreviewBugReportForwardResponse =
        decode(send(Routes.previewBugReportForward, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listBugReportDrafts(
        traceId: String = TraceId.next(),
    ): ListBugReportDraftsResponse =
        decode(send(Routes.listBugReportDrafts, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getBugReportDraft(
        draftId: String,
        traceId: String = TraceId.next(),
    ): GetBugReportDraftResponse =
        decode(send(Routes.getBugReportDraft, path = mapOf("draftId" to draftId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun discardBugReportDraft(
        draftId: String,
        traceId: String = TraceId.next(),
    ): DiscardBugReportDraftResponse =
        decode(send(Routes.discardBugReportDraft, path = mapOf("draftId" to draftId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun sendBugReportDraft(
        draftId: String,
        body: SendBugReportDraftRequest,
        traceId: String = TraceId.next(),
    ): SendBugReportDraftResponse =
        decode(send(Routes.sendBugReportDraft, path = mapOf("draftId" to draftId), body = encode(body), traceId = traceId))

    // ---- home ----------------------------------------------------------------------------

    /** Home's "Today's brief": null data when the user has no morning-brief routine. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun getHomeBrief(
        traceId: String = TraceId.next(),
    ): GetHomeBriefResponse =
        decode(send(Routes.getHomeBrief, traceId = traceId))

    // ---- dictation -----------------------------------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getAssistCapabilities(
        traceId: String = TraceId.next(),
    ): GetAssistCapabilitiesResponse =
        decode(send(Routes.getAssistCapabilities, traceId = traceId))

    /** One recording: [audio] is the file itself, [contentType] one of the accepted audio types (audio/mp4, ...). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun transcribeAudio(
        audio: ByteArray,
        contentType: String,
        clean: Boolean? = null,
        language: String? = null,
        traceId: String = TraceId.next(),
    ): TranscribeAudioResponse =
        decode(send(Routes.transcribeAudio, query = query("clean" to clean, "language" to language), bytes = audio to contentType, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun cleanDictation(
        body: CleanDictationRequest,
        traceId: String = TraceId.next(),
    ): CleanDictationResponse =
        decode(send(Routes.cleanDictation, body = encode(body), traceId = traceId))

    /** The composer's magic wand: [body]'s text corrected in the same format (plain or HTML). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun proofreadText(
        body: ProofreadTextRequest,
        traceId: String = TraceId.next(),
    ): ProofreadTextResponse =
        decode(send(Routes.proofreadText, body = encode(body), traceId = traceId))

    // ---- access and secret request cards ------------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listScopeRequests(
        status: String? = null,
        traceId: String = TraceId.next(),
    ): ListScopeRequestsResponse =
        decode(send(Routes.listScopeRequests, query = query("status" to status), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getScopeRequest(
        id: String,
        traceId: String = TraceId.next(),
    ): GetScopeRequestResponse =
        decode(send(Routes.getScopeRequest, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun decideScopeRequest(
        id: String,
        body: DecideScopeRequestRequest,
        traceId: String = TraceId.next(),
    ): DecideScopeRequestResponse =
        decode(send(Routes.decideScopeRequest, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getSecretRequest(
        id: String,
        traceId: String = TraceId.next(),
    ): GetSecretRequestResponse =
        decode(send(Routes.getSecretRequest, path = mapOf("id" to id), traceId = traceId))

    /**
     * Save a pending card's typed values (by its `fields` names) where the card names and settle
     * the card, in one call. The values are never logged here or answered back; a 409
     * `connection_held_by_member` is answered by resending with `takeOver = true`.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun submitSecretRequest(
        id: String,
        body: SubmitSecretRequestRequest,
        traceId: String = TraceId.next(),
    ): SubmitSecretRequestResponse =
        decode(send(Routes.submitSecretRequest, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun completeSecretRequest(
        id: String,
        traceId: String = TraceId.next(),
    ): CompleteSecretRequestResponse =
        decode(send(Routes.completeSecretRequest, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun authorizeSecretRequest(
        id: String,
        body: AuthorizeSecretRequestRequest,
        traceId: String = TraceId.next(),
    ): AuthorizeSecretRequestResponse =
        decode(send(Routes.authorizeSecretRequest, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun cancelSecretRequest(
        id: String,
        traceId: String = TraceId.next(),
    ): CancelSecretRequestResponse =
        decode(send(Routes.cancelSecretRequest, path = mapOf("id" to id), traceId = traceId))

    // ---- calls (spec C5) ------------------------------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getCallsCapability(traceId: String = TraceId.next()): GetCallsCapabilityData =
        data(send(Routes.getCallsCapability, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun startCall(threadId: String, body: StartCallRequest, traceId: String = TraceId.next()): StartCallData =
        data(send(Routes.startCall, path = mapOf("threadId" to threadId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getCall(id: String, traceId: String = TraceId.next()): GetCallData =
        data(send(Routes.getCall, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun stopCallTranscription(id: String, body: StopCallTranscriptionRequest, traceId: String = TraceId.next()): GetCallData =
        data(send(Routes.stopCallTranscription, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun joinCall(id: String, body: JoinCallRequest, traceId: String = TraceId.next()): JoinCallData =
        data(send(Routes.joinCall, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun leaveCall(id: String, body: LeaveCallRequest, traceId: String = TraceId.next()): LeaveCallByBeaconData =
        data(send(Routes.leaveCall, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    /** The page-unload leave: authorized by the join's leave token in the body, no session. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun leaveCallByBeacon(body: LeaveCallByBeaconRequest, traceId: String = TraceId.next()): LeaveCallByBeaconData =
        data(send(Routes.leaveCallByBeacon, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun declineCall(id: String, traceId: String = TraceId.next()): DeclineCallData =
        data(send(Routes.declineCall, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun endCall(id: String, traceId: String = TraceId.next()): EndCallData =
        data(send(Routes.endCall, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getMyCallRing(id: String, traceId: String = TraceId.next()): GetMyCallRingData =
        data(send(Routes.getMyCallRing, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun ringCallMembers(id: String, body: RingCallMembersRequest, traceId: String = TraceId.next()): RingCallMembersData =
        data(send(Routes.ringCallMembers, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    /**
     * One recorded audio chunk of this device's transcript (`audio/mp4` or `audio/webm`),
     * with its sequence number, capture start (epoch ms) and duration; [final] on the last.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun uploadCallChunk(
        id: String,
        deviceId: String,
        seq: Long,
        capturedAtMs: Long,
        durationMs: Long,
        final: Boolean,
        audio: ByteArray,
        contentType: String = "audio/mp4",
        traceId: String = TraceId.next(),
    ): UploadCallChunkData =
        data(
            send(
                Routes.uploadCallChunk,
                path = mapOf("id" to id),
                bytes = audio to contentType,
                headers = buildMap {
                    put("x-call-device", deviceId)
                    put("x-call-seq", seq.toString())
                    put("x-call-captured-at", capturedAtMs.toString())
                    put("x-call-duration-ms", durationMs.toString())
                    if (final) put("x-call-final", "1")
                },
                traceId = traceId,
            ),
        )

    /** Invite an outside person (an address, or a contact's name) into a scheduled or live call. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun inviteCallGuest(id: String, body: InviteCallGuestRequest, traceId: String = TraceId.next()): InviteCallGuestData =
        data(send(Routes.inviteCallGuest, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listCallGuests(id: String, traceId: String = TraceId.next()): List<ListCallGuestsDataItem> =
        data(send(Routes.listCallGuests, path = mapOf("id" to id), traceId = traceId))

    /** Withdraw a guest's join link ([linkId] from [listCallGuests]): the guest is taken out of the call. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun withdrawCallGuest(id: String, linkId: String, traceId: String = TraceId.next()): WithdrawCallGuestData =
        data(send(Routes.withdrawCallGuest, path = mapOf("id" to id, "linkId" to linkId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getCallTranscript(id: String, traceId: String = TraceId.next()): GetCallTranscriptData =
        data(send(Routes.getCallTranscript, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getCallSummary(id: String, traceId: String = TraceId.next()): GetCallSummaryData =
        data(send(Routes.getCallSummary, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun shareCallSummary(id: String, traceId: String = TraceId.next()): ShareCallSummaryData =
        data(send(Routes.shareCallSummary, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getCallSettings(traceId: String = TraceId.next()): GetCallSettingsData =
        data(send(Routes.getCallSettings, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateCallSettings(body: UpdateCallSettingsRequest, traceId: String = TraceId.next()): GetCallSettingsData =
        data(send(Routes.updateCallSettings, body = encode(body), traceId = traceId))

    /** The scopes the current access token grants, to show only the actions the user may take (never a security check). */
    suspend fun grantedScopes(): List<String> = sh.liaison.core.auth.TokenScopes.of(auth.currentAccessToken())


    // ---- Read and sign: the generic step SignFlow drives -----------------------------------

    /**
     * One token-bound Read and sign step (`/api/public/client-actions/<step>`): every status
     * comes back with its bare body (the steps answer no `{data}` envelope and refuse with
     * their own bodies), for [sh.liaison.core.sign.SignFlow] to read. The token travels in
     * [body] only, never in the URL or a log line. A step that takes the member's session
     * (verify, decide) carries the bearer; a 401 `session_required` refreshes it once.
     * Never retried otherwise: a lost decide is resolved by the flow, not resent here.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun clientActionStep(route: RouteSpec, body: JsonElement, traceId: String = TraceId.next()): ClientActionAnswer {
        val url = url(route, emptyMap(), emptyList())
        var bearer: String? = if (route.auth == RouteAuth.BEARER) auth.accessToken(refresher, traceId) else null
        var refreshed = false
        while (true) {
            logger.log(LogLevel.DEBUG, "→ ${route.method} ${route.path}", traceId)
            val response: HttpResponse =
                try {
                    http.request(url) {
                        build(route, bearer, body, null, traceId)
                        header(HttpHeaders.Accept, "application/json, application/pdf, image/webp")
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Throwable) {
                    throw ApiError.Offline(traceId, e)
                }
            val status = response.status.value
            val type = response.headers[HttpHeaders.ContentType]?.substringBefore(';')?.trim()?.lowercase().orEmpty()
            val bytes = response.readRawBytes()
            logger.log(LogLevel.DEBUG, "← $status ${route.method} ${route.path}", traceId)
            val answer = ClientActionAnswer(status, type, bytes, traceId)
            if (status == 401 && route.auth == RouteAuth.BEARER && !refreshed && answer.errorCode() == "session_required") {
                refreshed = true
                bearer = auth.refreshAfterRejected(bearer, refresher, traceId)
                continue
            }
            if (status == 426) fail(route, response, traceId)
            return answer
        }
    }

    // ---- contacts and companies (P4 T4.5) ---------------------------------------------------

    /** One page of the people list: `mode` people (default) or all senders, a search, a group. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun listContacts(
        page: Int,
        limit: Int,
        query: String? = null,
        mode: String? = null,
        groupId: String? = null,
        traceId: String = TraceId.next(),
    ): ListContactsResponse =
        decode(
            send(
                Routes.listContacts,
                query = query("page" to page, "limit" to limit, "query" to query, "mode" to mode, "groupId" to groupId),
                traceId = traceId,
            ),
        )

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getContact(id: String, traceId: String = TraceId.next()): ListContactGroupMembersDataItem =
        data(send(Routes.getContact, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateContact(id: String, body: UpdateContactRequest, traceId: String = TraceId.next()): ListContactGroupMembersDataItem =
        data(send(Routes.updateContact, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteContact(id: String, traceId: String = TraceId.next()) {
        send(Routes.deleteContact, path = mapOf("id" to id), traceId = traceId)
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getContactActivity(id: String, before: String? = null, traceId: String = TraceId.next()): GetCompanyActivityData =
        data(send(Routes.getContactActivity, path = mapOf("id" to id), query = query("before" to before), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listContactAddresses(id: String, traceId: String = TraceId.next()): ListContactAddressesResponse =
        decode(send(Routes.listContactAddresses, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun verifyContactAddress(
        id: String,
        addressId: String,
        body: VerifyContactAddressRequest,
        traceId: String = TraceId.next(),
    ): ListContactAddressesDataItem =
        data(send(Routes.verifyContactAddress, path = mapOf("id" to id, "aid" to addressId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun markContactAddressStale(
        id: String,
        addressId: String,
        body: MarkContactAddressStaleRequest,
        traceId: String = TraceId.next(),
    ): ListContactAddressesDataItem =
        data(send(Routes.markContactAddressStale, path = mapOf("id" to id, "aid" to addressId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun archiveContactAddress(id: String, addressId: String, traceId: String = TraceId.next()): ListContactAddressesDataItem =
        data(send(Routes.archiveContactAddress, path = mapOf("id" to id, "aid" to addressId), traceId = traceId))

    /** The contact's discussion thread (created on first open, the caller enrolled). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun openContactDiscussion(id: String, traceId: String = TraceId.next()): OpenCompanyDiscussionData =
        data(send(Routes.openContactDiscussion, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listGroupsOfContact(id: String, traceId: String = TraceId.next()): List<ListAdminUsersDataItemRolesItem> =
        data(send(Routes.listGroupsOfContact, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getContactSharing(id: String, traceId: String = TraceId.next()): GetContactSharingData =
        data(send(Routes.getContactSharing, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listContactGroups(traceId: String = TraceId.next()): List<ListContactGroupsDataItem> =
        data(send(Routes.listContactGroups, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createContactGroup(body: CreateContactGroupRequest, traceId: String = TraceId.next()): ListContactGroupsDataItem =
        data(send(Routes.createContactGroup, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun addContactGroupMembers(
        groupId: String,
        body: AddContactGroupMembersRequest,
        traceId: String = TraceId.next(),
    ): AddContactGroupMembersData =
        data(send(Routes.addContactGroupMembers, path = mapOf("id" to groupId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun mergeContacts(body: MergeContactsRequest, traceId: String = TraceId.next()): MergeContactsData =
        data(send(Routes.mergeContacts, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listTrustedSenders(traceId: String = TraceId.next()): List<ListTrustedSendersDataItem> =
        data(send(Routes.listTrustedSenders, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun addTrustedSender(body: AddTrustedSenderRequest, traceId: String = TraceId.next()): ListTrustedSendersDataItem =
        data(send(Routes.addTrustedSender, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun removeTrustedSender(id: String, traceId: String = TraceId.next()) {
        send(Routes.removeTrustedSender, path = mapOf("id" to id), traceId = traceId)
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listCompanies(
        page: Int,
        limit: Int,
        query: String? = null,
        traceId: String = TraceId.next(),
    ): ListCompaniesResponse =
        decode(send(Routes.listCompanies, query = query("page" to page, "limit" to limit, "query" to query), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getCompany(id: String, traceId: String = TraceId.next()): ListCompaniesDataItem =
        data(send(Routes.getCompany, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createCompany(body: CreateCompanyRequest, traceId: String = TraceId.next()): CreateCompanyResponse =
        decode(send(Routes.createCompany, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteCompany(id: String, traceId: String = TraceId.next()): DeleteCompanyData =
        data(send(Routes.deleteCompany, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getCompanyActivity(id: String, before: String? = null, traceId: String = TraceId.next()): GetCompanyActivityData =
        data(send(Routes.getCompanyActivity, path = mapOf("id" to id), query = query("before" to before), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun linkCompanyContacts(id: String, body: LinkCompanyContactsRequest, traceId: String = TraceId.next()): LinkCompanyContactsData =
        data(send(Routes.linkCompanyContacts, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun unlinkCompanyContacts(id: String, body: LinkCompanyContactsRequest, traceId: String = TraceId.next()): UnlinkCompanyContactsData =
        data(send(Routes.unlinkCompanyContacts, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun openCompanyDiscussion(id: String, traceId: String = TraceId.next()): OpenCompanyDiscussionData =
        data(send(Routes.openCompanyDiscussion, path = mapOf("id" to id), traceId = traceId))

    /** Companies that look like the same one (same web domain, name typed two ways). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun listSimilarCompanies(
        name: String? = null,
        domain: String? = null,
        excludeId: String? = null,
        traceId: String = TraceId.next(),
    ): List<ListSimilarCompaniesDataItem> =
        data(send(Routes.listSimilarCompanies, query = query("name" to name, "domain" to domain, "excludeId" to excludeId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listPortalPeople(id: String, traceId: String = TraceId.next()): List<ListPortalPeopleDataItem> =
        data(send(Routes.listPortalPeople, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun invitePortalPerson(id: String, body: InvitePortalPersonRequest, traceId: String = TraceId.next()): InvitePortalPersonData =
        data(send(Routes.invitePortalPerson, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun endPortalAccess(id: String, body: EndPortalAccessRequest, traceId: String = TraceId.next()): EndPortalAccessData =
        data(send(Routes.endPortalAccess, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listPortalAccessLog(id: String, traceId: String = TraceId.next()): List<ListPortalAccessLogDataItem> =
        data(send(Routes.listPortalAccessLog, path = mapOf("id" to id), traceId = traceId))

    // ---- read and sign (P4 T4.5) -------------------------------------------------------------

    /** The signed-in signer's own link token for a request (POST, so it never sits in a URL). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun getMyClientActionLink(id: String, traceId: String = TraceId.next()): GetMyClientActionLinkData =
        data(send(Routes.getMyClientActionLink, path = mapOf("id" to id), traceId = traceId))

    // The token-bound steps (`/api/public/client-actions/*`): bare JSON bodies, the link token
    // in the body only (never a URL). Verify and decide also carry the member's bearer.

    @Throws(ApiError::class, CancellationException::class)
    suspend fun openClientAction(token: String, traceId: String = TraceId.next()): OpenClientActionResponse =
        decode(send(Routes.openClientAction, body = encode(SendClientActionCodeRequest(t = token)), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getClientActionDocument(
        body: GetClientActionDocumentRequest,
        traceId: String = TraceId.next(),
    ): GetClientActionDocumentResponse =
        decode(send(Routes.getClientActionDocument, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun markClientActionSeen(body: MarkClientActionSeenRequest, traceId: String = TraceId.next()) {
        send(Routes.markClientActionSeen, body = encode(body), traceId = traceId)
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun sendClientActionCode(token: String, traceId: String = TraceId.next()): SendClientActionCodeResponse =
        decode(send(Routes.sendClientActionCode, body = encode(SendClientActionCodeRequest(t = token)), traceId = traceId))

    /** The code, name and capacity; answers the proof the decision carries. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun verifyClientActionCode(body: VerifyClientActionCodeRequest, traceId: String = TraceId.next()): String? {
        val answer: JsonElement = decode(send(Routes.verifyClientActionCode, body = encode(body), traceId = traceId))
        return JsonFields.string(answer, "proof")
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun decideClientAction(body: DecideClientActionRequest, traceId: String = TraceId.next()): DecideClientActionResponse =
        decode(send(Routes.decideClientAction, body = encode(body), traceId = traceId))

    // ---- contacts, client access and projects: the rest of the P4 routes ----------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun addContactAddress(
        id: String,
        body: AddContactAddressRequest,
        traceId: String = TraceId.next(),
    ): ListContactAddressesDataItem =
        data(send(Routes.addContactAddress, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun addProjectStatus(
        projectId: String,
        body: AddProjectStatusRequest,
        traceId: String = TraceId.next(),
    ): CreateProjectDataStatusesItem =
        data(send(Routes.addProjectStatus, path = mapOf("projectId" to projectId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun addTaskChecklistItems(
        projectId: String,
        taskId: String,
        body: AddTaskChecklistItemsRequest,
        /** A uuid kept until an answer arrives: a write sent again after a lost answer runs once. */
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): AddTaskChecklistItemsData =
        AddTaskChecklistItemsData(data<ChecklistWriteAnswer>(send(Routes.addTaskChecklistItems, path = mapOf("projectId" to projectId, "taskId" to taskId), body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId)).items)

    @Throws(ApiError::class, CancellationException::class)
    suspend fun archiveProject(projectId: String, traceId: String = TraceId.next()): CreateProjectData =
        data(send(Routes.archiveProject, path = mapOf("projectId" to projectId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createProject(
        body: CreateProjectRequest,
        /** A uuid kept until an answer arrives: a create pressed again after a lost answer runs once. */
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): CreateProjectData =
        data(send(Routes.createProject, body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createTask(
        projectId: String,
        body: CreateTaskRequest,
        /** A uuid kept until an answer arrives: a create pressed again after a lost answer runs once. */
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): ListProjectTasksDataItemsItem =
        data(send(Routes.createTask, path = mapOf("projectId" to projectId), body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteContactGroup(id: String, traceId: String = TraceId.next()): ListAdminUsersDataItemRolesItem =
        data(send(Routes.deleteContactGroup, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteProjectStatus(
        projectId: String,
        statusId: String,
        traceId: String = TraceId.next(),
    ): DeleteRoleData =
        data(send(Routes.deleteProjectStatus, path = mapOf("projectId" to projectId, "statusId" to statusId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteTask(projectId: String, taskId: String, traceId: String = TraceId.next()): DeleteRoleData =
        data(send(Routes.deleteTask, path = mapOf("projectId" to projectId, "taskId" to taskId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getClientActionSigning(traceId: String = TraceId.next()): JsonElement =
        data(send(Routes.getClientActionSigning, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getCompanySharing(id: String, traceId: String = TraceId.next()): GetCompanySharingData =
        data(send(Routes.getCompanySharing, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getDealBoard(projectId: String, traceId: String = TraceId.next()): GetDealBoardData =
        data(send(Routes.getDealBoard, path = mapOf("projectId" to projectId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getPortalSettings(traceId: String = TraceId.next()): GetPortalSettingsData =
        data(send(Routes.getPortalSettings, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getPortalSignIn(id: String, traceId: String = TraceId.next()): GetPortalSignInData =
        data(send(Routes.getPortalSignIn, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getProject(projectId: String, traceId: String = TraceId.next()): CreateProjectData =
        data(send(Routes.getProject, path = mapOf("projectId" to projectId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getProjectFields(projectId: String, traceId: String = TraceId.next()): GetProjectFieldsData =
        data(send(Routes.getProjectFields, path = mapOf("projectId" to projectId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getProjectTimePlan(projectId: String, traceId: String = TraceId.next()): GetProjectTimePlanData =
        data(send(Routes.getProjectTimePlan, path = mapOf("projectId" to projectId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getTask(projectId: String, taskId: String, traceId: String = TraceId.next()): GetTaskData =
        data(send(Routes.getTask, path = mapOf("projectId" to projectId, "taskId" to taskId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getTaskChecklist(
        projectId: String,
        taskId: String,
        traceId: String = TraceId.next(),
    ): GetTaskChecklistData =
        data(send(Routes.getTaskChecklist, path = mapOf("projectId" to projectId, "taskId" to taskId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listCompanyWaitingApprovals(
        id: String,
        traceId: String = TraceId.next(),
    ): ListCompanyWaitingApprovalsData =
        data(send(Routes.listCompanyWaitingApprovals, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listContactGroupMembers(id: String, traceId: String = TraceId.next()): ListContactGroupMembersResponse =
        decode(send(Routes.listContactGroupMembers, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listInvolvedTasks(
        days: Int? = null,
        projectId: String? = null,
        q: String? = null,
        release: String? = null,
        /** A JSON object: label group id to value id. */
        labels: String? = null,
        limit: Int? = null,
        traceId: String = TraceId.next(),
    ): ListInvolvedTasksData =
        data(send(Routes.listInvolvedTasks, query = query("days" to days, "projectId" to projectId, "q" to q, "release" to release, "labels" to labels, "limit" to limit), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listPortalLogReaders(id: String, traceId: String = TraceId.next()): ListPortalLogReadersData =
        data(send(Routes.listPortalLogReaders, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listPortalShares(id: String, traceId: String = TraceId.next()): List<ListPortalSharesDataItem> =
        data(send(Routes.listPortalShares, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listProjectReleases(traceId: String = TraceId.next()): List<ListProjectReleasesDataItem> =
        data(send(Routes.listProjectReleases, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listProjectTasks(
        projectId: String,
        /** "only": the project's trash. */
        archived: String? = null,
        release: String? = null,
        /** A JSON object: label group id to value id. */
        labels: String? = null,
        view: String? = null,
        traceId: String = TraceId.next(),
    ): ListProjectTasksData =
        data(
            send(
                Routes.listProjectTasks,
                path = mapOf("projectId" to projectId),
                query = query("archived" to archived, "release" to release, "labels" to labels, "view" to view),
                traceId = traceId,
            ),
        )

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listProjects(
        /** exclude (default), only or include. */
        archived: String? = null,
        q: String? = null,
        cursor: String? = null,
        limit: Int? = null,
        traceId: String = TraceId.next(),
    ): ListProjectsData =
        data(send(Routes.listProjects, query = query("archived" to archived, "q" to q, "cursor" to cursor, "limit" to limit), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listShareMembers(traceId: String = TraceId.next()): List<ListKnowledgeShareMembersDataItem> =
        data(send(Routes.listShareMembers, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listShareRoles(traceId: String = TraceId.next()): List<ListKnowledgeShareRolesDataItem> =
        data(send(Routes.listShareRoles, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun migrateProjectStatusTasks(
        projectId: String,
        statusId: String,
        body: MigrateProjectStatusTasksRequest,
        traceId: String = TraceId.next(),
    ): MigrateProjectStatusTasksData =
        data(send(Routes.migrateProjectStatusTasks, path = mapOf("projectId" to projectId, "statusId" to statusId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun moveTask(
        projectId: String,
        taskId: String,
        body: MoveTaskRequest,
        traceId: String = TraceId.next(),
    ): ListProjectTasksDataItemsItem =
        data(send(Routes.moveTask, path = mapOf("projectId" to projectId, "taskId" to taskId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun previewPortalPerson(
        id: String,
        userId: String,
        traceId: String = TraceId.next(),
    ): PreviewPortalPersonData =
        data(send(Routes.previewPortalPerson, path = mapOf("id" to id, "userId" to userId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun removeContactGroupMembers(
        groupId: String,
        body: AddContactGroupMembersRequest,
        traceId: String = TraceId.next(),
    ): AddContactGroupMembersData =
        data(send(Routes.removeContactGroupMembers, path = mapOf("id" to groupId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun removePortalPerson(
        companyId: String,
        userId: String,
        traceId: String = TraceId.next(),
    ): RemovePortalPersonData =
        data(send(Routes.removePortalPerson, path = mapOf("id" to companyId, "userId" to userId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun removeTaskChecklistItem(
        projectId: String,
        taskId: String,
        itemId: String,
        traceId: String = TraceId.next(),
    ): RemoveTaskChecklistItemData =
        data(send(Routes.removeTaskChecklistItem, path = mapOf("projectId" to projectId, "taskId" to taskId, "itemId" to itemId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun renameContactGroup(
        id: String,
        body: RenameContactGroupRequest,
        traceId: String = TraceId.next(),
    ): ListContactGroupsDataItem =
        data(send(Routes.renameContactGroup, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun reorderProjectStatuses(
        projectId: String,
        body: ReorderProjectStatusesRequest,
        traceId: String = TraceId.next(),
    ): List<CreateProjectDataStatusesItem> =
        data(send(Routes.reorderProjectStatuses, path = mapOf("projectId" to projectId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun requestClientActionHelp(
        body: RequestClientActionHelpRequest,
        traceId: String = TraceId.next(),
    ): RequestClientActionHelpResponse =
        decode(send(Routes.requestClientActionHelp, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun resetPortalPersonTotp(
        id: String,
        userId: String,
        traceId: String = TraceId.next(),
    ): ResetPortalPersonTotpData =
        data(send(Routes.resetPortalPersonTotp, path = mapOf("id" to id, "userId" to userId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun resolveContact(
        body: ResolveContactRequest,
        traceId: String = TraceId.next(),
    ): ListContactGroupMembersDataItem =
        data(send(Routes.resolveContact, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun restorePortalAccess(id: String, traceId: String = TraceId.next()): RestorePortalAccessData =
        data(send(Routes.restorePortalAccess, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun restoreProject(projectId: String, traceId: String = TraceId.next()): CreateProjectData =
        data(send(Routes.restoreProject, path = mapOf("projectId" to projectId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun restoreTask(
        projectId: String,
        taskId: String,
        traceId: String = TraceId.next(),
    ): ListProjectTasksDataItemsItem =
        data(send(Routes.restoreTask, path = mapOf("projectId" to projectId, "taskId" to taskId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setCompanySharing(
        id: String,
        body: SetCompanySharingRequest,
        traceId: String = TraceId.next(),
    ): GetCompanySharingData =
        data(send(Routes.setCompanySharing, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setContactSharing(
        id: String,
        body: SetContactSharingRequest,
        traceId: String = TraceId.next(),
    ): GetContactSharingData =
        data(send(Routes.setContactSharing, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setPortalSettings(
        body: SetPortalSettingsRequest,
        traceId: String = TraceId.next(),
    ): GetPortalSettingsData =
        data(send(Routes.setPortalSettings, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setPortalShare(
        id: String,
        body: SetPortalShareRequest,
        traceId: String = TraceId.next(),
    ): SetPortalShareData =
        data(send(Routes.setPortalShare, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setPortalSignIn(
        id: String,
        body: SetPortalSignInRequest,
        traceId: String = TraceId.next(),
    ): GetPortalSignInData =
        data(send(Routes.setPortalSignIn, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setProjectFields(
        projectId: String,
        body: SetProjectFieldsRequest,
        traceId: String = TraceId.next(),
    ): GetProjectFieldsData =
        data(send(Routes.setProjectFields, path = mapOf("projectId" to projectId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setProjectValidationLevels(
        projectId: String,
        body: SetProjectValidationLevelsRequest,
        traceId: String = TraceId.next(),
    ): SetProjectValidationLevelsData =
        data(send(Routes.setProjectValidationLevels, path = mapOf("projectId" to projectId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setTaskChecklistValidations(
        projectId: String,
        taskId: String,
        body: SetTaskChecklistValidationsRequest,
        /** A uuid kept until an answer arrives: a write sent again after a lost answer runs once. */
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): AddTaskChecklistItemsData =
        AddTaskChecklistItemsData(data<ChecklistWriteAnswer>(send(Routes.setTaskChecklistValidations, path = mapOf("projectId" to projectId, "taskId" to taskId), body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId)).items)

    @Throws(ApiError::class, CancellationException::class)
    suspend fun showPortalPersonWholeCompany(
        id: String,
        userId: String,
        traceId: String = TraceId.next(),
    ): ShowPortalPersonWholeCompanyData =
        data(send(Routes.showPortalPersonWholeCompany, path = mapOf("id" to id, "userId" to userId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateCompany(
        id: String,
        body: UpdateCompanyRequest,
        traceId: String = TraceId.next(),
    ): UpdateCompanyResponse =
        decode(send(Routes.updateCompany, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateContactAddress(
        id: String,
        addressId: String,
        body: UpdateContactAddressRequest,
        traceId: String = TraceId.next(),
    ): ListContactAddressesDataItem =
        data(send(Routes.updateContactAddress, path = mapOf("id" to id, "aid" to addressId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateProject(
        projectId: String,
        body: UpdateProjectRequest,
        traceId: String = TraceId.next(),
    ): CreateProjectData =
        data(send(Routes.updateProject, path = mapOf("projectId" to projectId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateProjectStatus(
        projectId: String,
        statusId: String,
        body: UpdateProjectStatusRequest,
        traceId: String = TraceId.next(),
    ): CreateProjectDataStatusesItem =
        data(send(Routes.updateProjectStatus, path = mapOf("projectId" to projectId, "statusId" to statusId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateTask(
        projectId: String,
        taskId: String,
        body: UpdateTaskRequest,
        traceId: String = TraceId.next(),
    ): ListProjectTasksDataItemsItem =
        data(send(Routes.updateTask, path = mapOf("projectId" to projectId, "taskId" to taskId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateTaskChecklistItem(
        projectId: String,
        taskId: String,
        itemId: String,
        body: UpdateTaskChecklistItemRequest,
        traceId: String = TraceId.next(),
    ): GetTaskChecklistDataItemsItem =
        data(send(Routes.updateTaskChecklistItem, path = mapOf("projectId" to projectId, "taskId" to taskId, "itemId" to itemId), body = encode(body), traceId = traceId))

    // ---- realtime (S16) ----------------------------------------------------------------

    /**
     * A fresh access token now, whatever the one in memory (the socket's 4010 close or a
     * 401 on the ticket exchange: the token's permission version is stale). Single flight
     * with every other refresh of this server.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun refreshAccessToken(traceId: String = TraceId.next()): String =
        auth.refreshAfterRejected(auth.currentAccessToken(), refresher, traceId)

    /**
     * A token newer than [rejected]: the session's current one when it already moved on (no
     * rotation), else a refresh (the add-on frame client's 401, which it throttles itself).
     */
    suspend fun refreshRejectedAccessToken(rejected: String, traceId: String = TraceId.next()): String =
        auth.refreshAfterRejected(rejected, refresher, traceId)

    /**
     * The headers every native request carries, the socket's upgrade included: native
     * mode, client and version, the constant User-Agent, and the trace id.
     */
    fun nativeHeaders(traceId: String): Map<String, String> =
        mapOf(
            NATIVE_HEADER to "1",
            CLIENT_HEADER to client.clientHeader,
            HttpHeaders.UserAgent to client.userAgent,
            REQUEST_ID_HEADER to traceId,
        )

    /**
     * The headers of an authorized request the typed routes do not cover: a file's bytes
     * sent to or read from this server's file relay (`/api/file-relay/...`, the download
     * URL of a relayed file), streamed by the platform so it can show progress. The
     * native headers and the bearer token, refreshed first when none is held. A 401 on
     * that request: call [refreshAccessToken] and try once more. Never for another host
     * (a presigned object-store URL carries its own signature).
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun authorizedHeaders(traceId: String = TraceId.next()): Map<String, String> =
        nativeHeaders(traceId) + (HttpHeaders.Authorization to "Bearer ${auth.accessToken(refresher, traceId)}")

    /**
     * The socket transport of this server: the same HTTP client as every call (the
     * platform engine, cookies off, no redirects), the native headers on the upgrade.
     */
    fun webSocketTransport(): WsTransport = KtorWsTransport(http) { nativeHeaders(TraceId.next()) }

    // ---- mail and mailbox encryption ---------------------------------------------------
    // The mail screens and the private-mailbox flow. Keys never leave the device: the
    // mailbox-keys routes carry only wrapped (sealed) key material. The client
    // re-encryption jobs (/api/mailbox/client-jobs) are not in the contract: they finish
    // on the desktop or web app.

    @Throws(ApiError::class, CancellationException::class)
    suspend fun answerMailboxPlaintextRequest(
        requestId: String,
        body: AnswerMailboxPlaintextRequestRequest,
        traceId: String = TraceId.next(),
    ): JsonElement =
        data(send(Routes.answerMailboxPlaintextRequest, path = mapOf("requestId" to requestId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun answerMailboxSearchRequest(
        requestId: String,
        body: AnswerMailboxSearchRequestRequest,
        traceId: String = TraceId.next(),
    ): JsonElement =
        data(send(Routes.answerMailboxSearchRequest, path = mapOf("requestId" to requestId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getFileInline(
        id: String,
        variant: String? = null,
        download: String? = null,
        range: String? = null,
        traceId: String = TraceId.next(),
    ): BinaryAnswer =
        binary(send(Routes.getFileInline, path = mapOf("id" to id), query = query("variant" to variant, "download" to download), headers = listOfNotNull(range?.let { "Range" to it }).toMap(), binary = true, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listMailAccounts(
        traceId: String = TraceId.next(),
    ): List<ListMailAccountsDataItem> =
        data(send(Routes.listMailAccounts, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setMailAccountVisibility(
        id: String,
        body: SetMailAccountVisibilityRequest,
        traceId: String = TraceId.next(),
    ): SetMailAccountVisibilityData =
        data(send(Routes.setMailAccountVisibility, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listMailAccountAssignees(
        id: String,
        traceId: String = TraceId.next(),
    ): List<ListMailAccountAssigneesDataItem> =
        data(send(Routes.listMailAccountAssignees, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun allowMailSenderImages(
        id: String,
        body: AllowMailSenderImagesRequest,
        traceId: String = TraceId.next(),
    ): AllowMailSenderImagesData =
        data(send(Routes.allowMailSenderImages, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun syncMailAccount(
        id: String,
        traceId: String = TraceId.next(),
    ): SyncMailAccountData =
        data(send(Routes.syncMailAccount, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getMailAccountSyncStatus(
        id: String,
        traceId: String = TraceId.next(),
    ): GetMailAccountSyncStatusData =
        data(send(Routes.getMailAccountSyncStatus, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun checkMailCompose(
        body: CheckMailComposeRequest,
        traceId: String = TraceId.next(),
    ): CheckMailComposeData =
        data(send(Routes.checkMailCompose, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listMailConversations(
        limit: Int? = null,
        cursor: String? = null,
        accountId: String? = null,
        ownership: String? = null,
        status: String? = null,
        isRead: Boolean? = null,
        isStarred: Boolean? = null,
        assignedTo: String? = null,
        contactId: String? = null,
        ids: String? = null,
        category: String? = null,
        traceId: String = TraceId.next(),
    ): ListMailConversationsResponse =
        decode(send(Routes.listMailConversations, query = query("limit" to limit, "cursor" to cursor, "accountId" to accountId, "ownership" to ownership, "status" to status, "isRead" to isRead, "isStarred" to isStarred, "assignedTo" to assignedTo, "contactId" to contactId, "ids" to ids, "category" to category), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun searchMailConversations(
        body: SearchMailConversationsRequest,
        traceId: String = TraceId.next(),
    ): List<ListMailConversationsDataItem> =
        data(send(Routes.searchMailConversations, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getMailConversation(
        id: String,
        messageCursor: String? = null,
        messageLimit: Int? = null,
        traceId: String = TraceId.next(),
    ): GetMailConversationData =
        data(send(Routes.getMailConversation, path = mapOf("id" to id), query = query("messageCursor" to messageCursor, "messageLimit" to messageLimit), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateMailConversation(
        id: String,
        body: UpdateMailConversationRequest,
        traceId: String = TraceId.next(),
    ): UpdateMailConversationData =
        data(send(Routes.updateMailConversation, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listMailDrafts(
        traceId: String = TraceId.next(),
    ): List<ListMailDraftsDataItem> =
        data(send(Routes.listMailDrafts, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createMailDraft(
        body: CreateMailDraftRequest,
        traceId: String = TraceId.next(),
    ): ListMailDraftsDataItem =
        data(send(Routes.createMailDraft, body = encode(body), traceId = traceId))

    /**
     * [createMailDraft] with an [idempotencyKey]: the same key again after a lost answer
     * gets the first draft's id back (a replay carries ids only), never a second draft.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun createMailDraftOnce(
        body: CreateMailDraftRequest,
        idempotencyKey: String,
        traceId: String = TraceId.next(),
    ): String =
        data<CreatedId>(send(Routes.createMailDraft, body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId)).id

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteMailDraft(
        id: String,
        traceId: String = TraceId.next(),
    ): DeleteRoleData =
        data(send(Routes.deleteMailDraft, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getMailDraft(
        id: String,
        traceId: String = TraceId.next(),
    ): ListMailDraftsDataItem =
        data(send(Routes.getMailDraft, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateMailDraft(
        id: String,
        body: UpdateMailDraftRequest,
        traceId: String = TraceId.next(),
    ): ListMailDraftsDataItem =
        data(send(Routes.updateMailDraft, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun sendMailDraft(
        id: String,
        body: SendMailDraftRequest,
        traceId: String = TraceId.next(),
    ): SendMailDraftData =
        data(send(Routes.sendMailDraft, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    /**
     * [sendMailDraft] with an [idempotencyKey]: the same key again after a lost answer
     * replays the first send's 2xx and sends nothing. A replay carries no ids, so the
     * answer's ids are null then: the message went, where is for the list to show.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun sendMailDraftOnce(
        id: String,
        body: SendMailDraftRequest,
        idempotencyKey: String,
        traceId: String = TraceId.next(),
    ): SentMailIds =
        data(send(Routes.sendMailDraft, path = mapOf("id" to id), body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getMailProxiedImage(
        url: String,
        traceId: String = TraceId.next(),
    ): BinaryAnswer =
        binary(send(Routes.getMailProxiedImage, query = query("url" to url), binary = true, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listMailProviders(
        traceId: String = TraceId.next(),
    ): List<ListMailProvidersDataItem> =
        data(send(Routes.listMailProviders, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setMailProviderEnabled(
        providerId: String,
        body: SetMailProviderEnabledRequest,
        traceId: String = TraceId.next(),
    ): ListMailProvidersDataItem =
        data(send(Routes.setMailProviderEnabled, path = mapOf("providerId" to providerId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun armMailboxes(
        traceId: String = TraceId.next(),
    ): ArmMailboxesResponse =
        decode(send(Routes.armMailboxes, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun enrollMailboxKeyring(
        body: EnrollMailboxKeyringRequest,
        traceId: String = TraceId.next(),
    ): EnrollMailboxKeyringResponse =
        decode(send(Routes.enrollMailboxKeyring, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun recordMailboxIntegrityAlarmCleared(
        body: RecordMailboxIntegrityAlarmClearedRequest,
        traceId: String = TraceId.next(),
    ): RecordMailboxIntegrityAlarmClearedData =
        data(send(Routes.recordMailboxIntegrityAlarmCleared, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getMailboxKeyring(
        traceId: String = TraceId.next(),
    ): GetMailboxKeyringData =
        data(send(Routes.getMailboxKeyring, traceId = traceId))

    /**
     * The person's own sealed messages, ciphertext and envelope only (the sealed
     * listing): by id ([ids], at most 200; another person's id does not come back)
     * or a walk over the change [cursor]. Never the plaintext `verify` mode.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun listSealedMailboxMessages(
        ids: List<String>? = null,
        cursor: String? = null,
        limit: Int? = null,
        traceId: String = TraceId.next(),
    ): ListSealedMailboxMessagesData =
        data(send(Routes.listSealedMailboxMessages, query = query("ids" to ids?.joinToString(","), "cursor" to cursor, "limit" to limit, "mode" to "sealed"), traceId = traceId))

    /** The person's mailbox client jobs (pending, claimed, failed, expired): envelope only. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun listMailboxClientJobs(
        traceId: String = TraceId.next(),
    ): List<ListMailboxClientJobsDataItem> =
        data(send(Routes.listMailboxClientJobs, traceId = traceId))

    /** The person's preferences: the apps read the relayed agent-mail-access switch. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun getUserPreferences(traceId: String = TraceId.next()): GetUserPreferencesData =
        data(send(Routes.getUserPreferences, traceId = traceId))

    /** Take a pending job's lease, single winner (409 when another device holds it). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun claimMailboxClientJob(id: String, body: ClaimMailboxClientJobRequest, traceId: String = TraceId.next()): ClaimMailboxClientJobData =
        data(send(Routes.claimMailboxClientJob, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    /** Finish a claimed job: `done` with the sealed result, or `failed` (409 when the lease moved on). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun completeMailboxClientJob(id: String, body: CompleteMailboxClientJobRequest, traceId: String = TraceId.next()): ListMailboxClientJobsDataItem =
        data(send(Routes.completeMailboxClientJob, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun resetMailbox(
        body: ResetMailboxRequest,
        traceId: String = TraceId.next(),
    ): ResetMailboxData =
        data(send(Routes.resetMailbox, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun addMailboxWrap(
        body: AddMailboxWrapRequest,
        traceId: String = TraceId.next(),
    ): EnrollMailboxKeyringDataWrapsItem =
        data(send(Routes.addMailboxWrap, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteMailboxWrap(
        id: String,
        traceId: String = TraceId.next(),
    ): DeleteRoleData =
        data(send(Routes.deleteMailboxWrap, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getMailboxWrapBlob(
        id: String,
        traceId: String = TraceId.next(),
    ): GetMailboxWrapBlobData =
        data(send(Routes.getMailboxWrapBlob, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getMailboxEncryptionSettings(
        traceId: String = TraceId.next(),
    ): GetMailboxEncryptionSettingsData =
        data(send(Routes.getMailboxEncryptionSettings, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun makeMailboxPrivate(
        accountId: String,
        traceId: String = TraceId.next(),
    ): MakeMailboxPrivateData =
        data(send(Routes.makeMailboxPrivate, path = mapOf("accountId" to accountId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getMailboxTransparentProgress(
        accountId: String,
        traceId: String = TraceId.next(),
    ): GetMailboxTransparentProgressData =
        data(send(Routes.getMailboxTransparentProgress, path = mapOf("accountId" to accountId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun startMailboxTransparent(
        accountId: String,
        body: StartMailboxTransparentRequest,
        traceId: String = TraceId.next(),
    ): GetMailboxTransparentProgressData =
        data(send(Routes.startMailboxTransparent, path = mapOf("accountId" to accountId), body = encode(body), traceId = traceId))

    /** During a move to transparent: one page of what is still sealed to the owner alone. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun listMailboxTransparentPending(
        accountId: String,
        entity: String,
        after: String? = null,
        limit: Int? = null,
        traceId: String = TraceId.next(),
    ): ListMailboxTransparentPendingData =
        data(send(Routes.listMailboxTransparentPending, path = mapOf("accountId" to accountId), query = query("entity" to entity, "after" to after, "limit" to limit), traceId = traceId))

    /** During a move to transparent: rows this device opened, with the field keys they opened under. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun applyMailboxTransparentBatch(
        accountId: String,
        body: ApplyMailboxTransparentBatchRequest,
        traceId: String = TraceId.next(),
    ): ApplyMailboxTransparentBatchData =
        data(send(Routes.applyMailboxTransparentBatch, path = mapOf("accountId" to accountId), body = encode(body), traceId = traceId))

    /**
     * During a move to transparent: one attachment this device opened, with its content key
     * ([ck]) and the field key it opened under ([fk]), all in a multipart body (`ck`, `fk`,
     * `file`): the keys never go in the URL, where access logs and proxies would keep them.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun applyMailboxTransparentFile(
        accountId: String,
        fileId: String,
        ck: String,
        fk: String,
        bytes: ByteArray,
        traceId: String = TraceId.next(),
    ): ApplyMailboxTransparentFileData =
        data(
            send(
                Routes.applyMailboxTransparentFile,
                path = mapOf("accountId" to accountId, "fileId" to fileId),
                form = FormBody(listOf("ck" to ck, "fk" to fk), "file", bytes, "application/octet-stream"),
                traceId = traceId,
            ),
        )

    /** During a move to transparent: flip the mailbox once nothing is left, else what remains. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun finishMailboxTransparent(
        accountId: String,
        traceId: String = TraceId.next(),
    ): FinishMailboxTransparentData =
        data(send(Routes.finishMailboxTransparent, path = mapOf("accountId" to accountId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setMailboxEncryptionPolicy(
        body: SetMailboxEncryptionPolicyRequest,
        traceId: String = TraceId.next(),
    ): SetMailboxEncryptionPolicyData =
        data(send(Routes.setMailboxEncryptionPolicy, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setMailboxEncryptionPreference(
        body: SetMailboxEncryptionPreferenceRequest,
        traceId: String = TraceId.next(),
    ): SetMailboxEncryptionPolicyData =
        data(send(Routes.setMailboxEncryptionPreference, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getMailboxMigrationState(
        traceId: String = TraceId.next(),
    ): GetMailboxMigrationStateData? =
        data(send(Routes.getMailboxMigrationState, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun issueMailboxVerifyNonce(
        traceId: String = TraceId.next(),
    ): IssueMailboxVerifyNonceData =
        data(send(Routes.issueMailboxVerifyNonce, traceId = traceId))

    // ---- transport ---------------------------------------------------------------------

    private suspend fun presentRefreshToken(refreshToken: String, traceId: String): RefreshOutcome =
        try {
            val session = refreshSession(RefreshSessionRequest(refreshToken = refreshToken), traceId)
            RefreshOutcome.Rotated(session.accessToken, session.refreshToken)
        } catch (e: ApiError.Http) {
            when {
                // A11: a race is never an ended session (409 is the server's answer; a 401
                // that names the race is read the same way).
                e.code == AuthStore.REFRESH_RACE_CODE && (e.status == 409 || e.status == 401) -> RefreshOutcome.Race
                e.status == 401 -> RefreshOutcome.Rejected
                else -> throw e
            }
        }

    private class Answer(
        val status: Int,
        val text: String,
        val traceId: String,
        /** A binary route's body (an image, a file); null for a JSON answer. */
        val bytes: ByteArray? = null,
        val contentType: String? = null,
    )

    @Throws(ApiError::class, CancellationException::class)
    suspend fun addToKnowledgeCollection(
        id: String,
        body: AddToKnowledgeCollectionRequest,
        traceId: String = TraceId.next(),
    ): RevokeUserDimensionData =
        data(send(Routes.addToKnowledgeCollection, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun archiveKnowledgeCollection(
        id: String,
        traceId: String = TraceId.next(),
    ): ListKnowledgeCollectionsDataItem =
        data(send(Routes.archiveKnowledgeCollection, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun archiveKnowledgeDocument(
        id: String,
        traceId: String = TraceId.next(),
    ): ListKnowledgeDocumentsDataItem =
        data(send(Routes.archiveKnowledgeDocument, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun archiveKnowledgeSourceLink(
        id: String,
        traceId: String = TraceId.next(),
    ): GetKnowledgeSourceLinkData =
        data(send(Routes.archiveKnowledgeSourceLink, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun clearDashboardViewerState(
        id: String,
        traceId: String = TraceId.next(),
    ): ClearDashboardViewerStateData =
        data(send(Routes.clearDashboardViewerState, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createDashboard(
        body: CreateDashboardRequest,
        traceId: String = TraceId.next(),
    ): CreateDashboardData =
        data(send(Routes.createDashboard, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createDashboardTable(
        body: CreateDashboardTableRequest,
        /** A uuid kept until an answer arrives: a create pressed again after a lost answer runs once. */
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): ListDashboardTablesDataTablesItem =
        data(send(Routes.createDashboardTable, body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createKnowledgeCollection(
        body: CreateKnowledgeCollectionRequest,
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): ListKnowledgeCollectionsDataItem =
        data(send(Routes.createKnowledgeCollection, body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createKnowledgeDocument(
        body: CreateKnowledgeDocumentRequest,
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): CreateKnowledgeDocumentData =
        data(send(Routes.createKnowledgeDocument, body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createKnowledgeTag(
        body: CreateKnowledgeTagRequest,
        traceId: String = TraceId.next(),
    ): ListKnowledgeTagsDataItem =
        data(send(Routes.createKnowledgeTag, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteDashboard(
        id: String,
        traceId: String = TraceId.next(),
    ): DeleteRoleData =
        data(send(Routes.deleteDashboard, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteDashboardTable(
        id: String,
        traceId: String = TraceId.next(),
    ): DeleteRoleData =
        data(send(Routes.deleteDashboardTable, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteKnowledgeDocument(
        id: String,
        traceId: String = TraceId.next(),
    ): DeleteKnowledgeDocumentData =
        data(send(Routes.deleteKnowledgeDocument, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteKnowledgeSyncedSource(
        id: String,
        traceId: String = TraceId.next(),
    ): DeleteKnowledgeSyncedSourceData =
        data(send(Routes.deleteKnowledgeSyncedSource, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun discardUntouchedKnowledgeDocument(
        id: String,
        traceId: String = TraceId.next(),
    ): DiscardUntouchedKnowledgeDocumentData =
        data(send(Routes.discardUntouchedKnowledgeDocument, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun duplicateDashboard(
        id: String,
        body: DuplicateDashboardRequest,
        /** A uuid kept until an answer arrives: a copy pressed again after a lost answer is made once. */
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): CreateDashboardData =
        data(send(Routes.duplicateDashboard, path = mapOf("id" to id), body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getDashboard(
        id: String,
        traceId: String = TraceId.next(),
    ): GetDashboardData =
        data(send(Routes.getDashboard, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getDashboardBlockCsv(
        id: String,
        blockId: String,
        /** The range and filters the block shows (the route reads the same query as the data). */
        range: String? = null,
        from: String? = null,
        to: String? = null,
        compare: String? = null,
        filters: Map<String, List<String>> = emptyMap(),
        traceId: String = TraceId.next(),
    ): BinaryAnswer =
        binary(send(Routes.getDashboardBlockCsv, path = mapOf("id" to id, "blockId" to blockId), query = query("range" to range, "from" to from, "to" to to, "compare" to compare) + filterQuery(filters), binary = true, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getDashboardBlockData(
        id: String,
        blockId: String,
        range: String? = null,
        from: String? = null,
        to: String? = null,
        compare: String? = null,
        refresh: String? = null,
        /** The dashboard's filter values (`f.<filterId>=value`, repeated for a multi filter; the route's summary). */
        filters: Map<String, List<String>> = emptyMap(),
        traceId: String = TraceId.next(),
    ): GetDashboardBlockDataData =
        data(send(Routes.getDashboardBlockData, path = mapOf("id" to id, "blockId" to blockId), query = query("range" to range, "from" to from, "to" to to, "compare" to compare, "refresh" to refresh) + filterQuery(filters), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getDashboardBlockRows(
        id: String,
        blockId: String,
        range: String? = null,
        from: String? = null,
        to: String? = null,
        category: String? = null,
        series: String? = null,
        layer: String? = null,
        row: String? = null,
        offset: String? = null,
        limit: String? = null,
        /** The dashboard's filter values, as [getDashboardBlockData] sends them. */
        filters: Map<String, List<String>> = emptyMap(),
        traceId: String = TraceId.next(),
    ): GetDashboardBlockRowsData =
        data(send(Routes.getDashboardBlockRows, path = mapOf("id" to id, "blockId" to blockId), query = query("range" to range, "from" to from, "to" to to, "category" to category, "series" to series, "layer" to layer, "row" to row, "offset" to offset, "limit" to limit) + filterQuery(filters), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getDashboardBlockRowsCsv(
        id: String,
        blockId: String,
        /** The range and filters the block shows (the route reads the same query as the data). */
        range: String? = null,
        from: String? = null,
        to: String? = null,
        compare: String? = null,
        filters: Map<String, List<String>> = emptyMap(),
        traceId: String = TraceId.next(),
    ): BinaryAnswer =
        binary(send(Routes.getDashboardBlockRowsCsv, path = mapOf("id" to id, "blockId" to blockId), query = query("range" to range, "from" to from, "to" to to, "compare" to compare) + filterQuery(filters), binary = true, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getDashboardFilterOptions(
        id: String,
        filterId: String,
        range: String? = null,
        from: String? = null,
        to: String? = null,
        q: String? = null,
        /** The other filters' values: a filter's options follow them as on the web. */
        filters: Map<String, List<String>> = emptyMap(),
        traceId: String = TraceId.next(),
    ): GetDashboardFilterOptionsData =
        data(send(Routes.getDashboardFilterOptions, path = mapOf("id" to id, "filterId" to filterId), query = query("range" to range, "from" to from, "to" to to, "q" to q) + filterQuery(filters), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getDashboardPdf(
        id: String,
        /** The range and filters the dashboard shows ("for the range in the query", else its defaults). */
        range: String? = null,
        from: String? = null,
        to: String? = null,
        compare: String? = null,
        filters: Map<String, List<String>> = emptyMap(),
        traceId: String = TraceId.next(),
    ): BinaryAnswer =
        binary(send(Routes.getDashboardPdf, path = mapOf("id" to id), query = query("range" to range, "from" to from, "to" to to, "compare" to compare) + filterQuery(filters), binary = true, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getDashboardSharing(
        id: String,
        traceId: String = TraceId.next(),
    ): GetDashboardTableSharingData =
        data(send(Routes.getDashboardSharing, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getDashboardTable(
        id: String,
        traceId: String = TraceId.next(),
    ): ListDashboardTablesDataTablesItem =
        data(send(Routes.getDashboardTable, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getDashboardTableSharing(
        id: String,
        traceId: String = TraceId.next(),
    ): GetDashboardTableSharingData =
        data(send(Routes.getDashboardTableSharing, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getDashboardVersion(
        id: String,
        version: String,
        traceId: String = TraceId.next(),
    ): GetDashboardVersionData =
        data(send(Routes.getDashboardVersion, path = mapOf("id" to id, "version" to version), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getDashboardViewerState(
        id: String,
        traceId: String = TraceId.next(),
    ): GetDashboardViewerStateData? =
        data(send(Routes.getDashboardViewerState, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getKnowledgeBacklinks(
        id: String,
        traceId: String = TraceId.next(),
    ): GetKnowledgeBacklinksData =
        data(send(Routes.getKnowledgeBacklinks, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getKnowledgeDocument(
        id: String,
        traceId: String = TraceId.next(),
    ): GetKnowledgeDocumentResponse =
        decode(send(Routes.getKnowledgeDocument, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getKnowledgeDocumentSharing(
        id: String,
        traceId: String = TraceId.next(),
    ): GetKnowledgeDocumentSharingData =
        data(send(Routes.getKnowledgeDocumentSharing, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getKnowledgeFolderPage(
        id: String,
        traceId: String = TraceId.next(),
    ): GetKnowledgeFolderPageData =
        data(send(Routes.getKnowledgeFolderPage, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getKnowledgeHome(
        traceId: String = TraceId.next(),
    ): GetKnowledgeHomeData =
        data(send(Routes.getKnowledgeHome, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getKnowledgeSourceLink(
        id: String,
        traceId: String = TraceId.next(),
    ): GetKnowledgeSourceLinkData =
        data(send(Routes.getKnowledgeSourceLink, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getKnowledgeSourcePolicy(
        source: String,
        traceId: String = TraceId.next(),
    ): GetKnowledgeSourcePolicyData =
        data(send(Routes.getKnowledgeSourcePolicy, path = mapOf("source" to source), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getKnowledgeTrashEntry(
        id: String,
        traceId: String = TraceId.next(),
    ): ListKnowledgeTrashDataItem =
        data(send(Routes.getKnowledgeTrashEntry, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getKnowledgeTree(
        traceId: String = TraceId.next(),
    ): List<GetKnowledgeTreeDataItem> =
        data(send(Routes.getKnowledgeTree, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getKnowledgeVersion(
        id: String,
        vid: String,
        traceId: String = TraceId.next(),
    ): GetKnowledgeVersionData =
        data(send(Routes.getKnowledgeVersion, path = mapOf("id" to id, "vid" to vid), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listDashboardTableChanges(
        id: String,
        rowId: String? = null,
        limit: String? = null,
        cursor: String? = null,
        traceId: String = TraceId.next(),
    ): ListDashboardTableChangesData =
        data(send(Routes.listDashboardTableChanges, path = mapOf("id" to id), query = query("rowId" to rowId, "limit" to limit, "cursor" to cursor), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listDashboardTableRows(
        id: String,
        limit: String? = null,
        cursor: String? = null,
        sort: String? = null,
        dir: String? = null,
        q: String? = null,
        traceId: String = TraceId.next(),
    ): ListDashboardTableRowsData =
        data(send(Routes.listDashboardTableRows, path = mapOf("id" to id), query = query("limit" to limit, "cursor" to cursor, "sort" to sort, "dir" to dir, "q" to q), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listDashboardTables(
        traceId: String = TraceId.next(),
    ): ListDashboardTablesData =
        data(send(Routes.listDashboardTables, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listDashboardVersions(
        id: String,
        traceId: String = TraceId.next(),
    ): ListDashboardVersionsData =
        data(send(Routes.listDashboardVersions, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listDashboards(
        traceId: String = TraceId.next(),
    ): List<ListDashboardsDataItem> =
        data(send(Routes.listDashboards, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listKnowledgeCollections(
        traceId: String = TraceId.next(),
    ): List<ListKnowledgeCollectionsDataItem> =
        data(send(Routes.listKnowledgeCollections, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listKnowledgeDocuments(
        filter: String? = null,
        traceId: String = TraceId.next(),
    ): List<ListKnowledgeDocumentsDataItem> =
        data(send(Routes.listKnowledgeDocuments, query = query("filter" to filter), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listKnowledgeShareMembers(
        traceId: String = TraceId.next(),
    ): List<ListKnowledgeShareMembersDataItem> =
        data(send(Routes.listKnowledgeShareMembers, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listKnowledgeShareRoles(
        traceId: String = TraceId.next(),
    ): List<ListKnowledgeShareRolesDataItem> =
        data(send(Routes.listKnowledgeShareRoles, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listKnowledgeSourceKinds(
        traceId: String = TraceId.next(),
    ): List<ListKnowledgeSourceKindsDataItem> =
        data(send(Routes.listKnowledgeSourceKinds, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listKnowledgeSyncedSources(
        traceId: String = TraceId.next(),
    ): List<ListKnowledgeSyncedSourcesDataItem> =
        data(send(Routes.listKnowledgeSyncedSources, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listKnowledgeTags(
        traceId: String = TraceId.next(),
    ): List<ListKnowledgeTagsDataItem> =
        data(send(Routes.listKnowledgeTags, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listKnowledgeTrash(
        traceId: String = TraceId.next(),
    ): List<ListKnowledgeTrashDataItem> =
        data(send(Routes.listKnowledgeTrash, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listKnowledgeVersions(
        id: String,
        traceId: String = TraceId.next(),
    ): List<ListKnowledgeVersionsDataItem> =
        data(send(Routes.listKnowledgeVersions, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun moveKnowledgeDocument(
        id: String,
        body: MoveKnowledgeDocumentRequest,
        traceId: String = TraceId.next(),
    ): RevokeUserDimensionData =
        data(send(Routes.moveKnowledgeDocument, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun pickKnowledgePages(
        q: String? = null,
        traceId: String = TraceId.next(),
    ): List<GetKnowledgeFolderPageDataPagesItem> =
        data(send(Routes.pickKnowledgePages, query = query("q" to q), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun removeFromKnowledgeCollection(
        id: String,
        body: RemoveFromKnowledgeCollectionRequest,
        traceId: String = TraceId.next(),
    ): RemoveFromKnowledgeCollectionData =
        data(send(Routes.removeFromKnowledgeCollection, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun resolveKnowledgePages(
        body: ResolveKnowledgePagesRequest,
        traceId: String = TraceId.next(),
    ): List<GetKnowledgeFolderPageDataPagesItem> =
        data(send(Routes.resolveKnowledgePages, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun restoreKnowledgeDocument(
        id: String,
        traceId: String = TraceId.next(),
    ): ListKnowledgeDocumentsDataItem =
        data(send(Routes.restoreKnowledgeDocument, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun restoreKnowledgeVersion(
        id: String,
        vid: String,
        body: RestoreKnowledgeVersionRequest,
        traceId: String = TraceId.next(),
    ): CreateKnowledgeDocumentData =
        data(send(Routes.restoreKnowledgeVersion, path = mapOf("id" to id, "vid" to vid), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun saveUnappliedKnowledgeVersion(
        id: String,
        body: SaveUnappliedKnowledgeVersionRequest,
        traceId: String = TraceId.next(),
    ): RevokeUserDimensionData =
        data(send(Routes.saveUnappliedKnowledgeVersion, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun searchDashboardTableLinks(
        app: String? = null,
        entityType: String? = null,
        table: String? = null,
        q: String? = null,
        traceId: String = TraceId.next(),
    ): SearchDashboardTableLinksData =
        data(send(Routes.searchDashboardTableLinks, query = query("app" to app, "entityType" to entityType, "table" to table, "q" to q), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun searchKnowledge(
        body: SearchKnowledgeRequest,
        traceId: String = TraceId.next(),
    ): SearchKnowledgeData =
        data(send(Routes.searchKnowledge, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setDashboardSharing(
        id: String,
        body: SetDashboardSharingRequest,
        traceId: String = TraceId.next(),
    ): GetDashboardTableSharingData =
        data(send(Routes.setDashboardSharing, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setDashboardTableSharing(
        id: String,
        body: SetDashboardTableSharingRequest,
        traceId: String = TraceId.next(),
    ): GetDashboardTableSharingData =
        data(send(Routes.setDashboardTableSharing, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setDashboardViewerState(
        id: String,
        body: SetDashboardViewerStateRequest,
        traceId: String = TraceId.next(),
    ): GetDashboardViewerStateData =
        data(send(Routes.setDashboardViewerState, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setKnowledgeDocumentSharing(
        id: String,
        body: SetKnowledgeDocumentSharingRequest,
        traceId: String = TraceId.next(),
    ): GetKnowledgeDocumentSharingData =
        data(send(Routes.setKnowledgeDocumentSharing, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun startKnowledgeFolderPage(
        id: String,
        body: StartKnowledgeFolderPageRequest,
        traceId: String = TraceId.next(),
    ): StartKnowledgeFolderPageData =
        data(send(Routes.startKnowledgeFolderPage, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun trashKnowledgeDocument(
        id: String,
        traceId: String = TraceId.next(),
    ): ListKnowledgeDocumentsDataItem =
        data(send(Routes.trashKnowledgeDocument, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun undoDashboardTableChange(
        id: String,
        changeId: String,
        traceId: String = TraceId.next(),
    ): UndoDashboardTableChangeData =
        data(send(Routes.undoDashboardTableChange, path = mapOf("id" to id, "changeId" to changeId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateDashboard(
        id: String,
        body: UpdateDashboardRequest,
        traceId: String = TraceId.next(),
    ): CreateDashboardData =
        data(send(Routes.updateDashboard, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateDashboardTable(
        id: String,
        body: UpdateDashboardTableRequest,
        traceId: String = TraceId.next(),
    ): ListDashboardTablesDataTablesItem =
        data(send(Routes.updateDashboardTable, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateKnowledgeCollection(
        id: String,
        body: UpdateKnowledgeCollectionRequest,
        traceId: String = TraceId.next(),
    ): ListKnowledgeCollectionsDataItem =
        data(send(Routes.updateKnowledgeCollection, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateKnowledgeDocument(
        id: String,
        body: UpdateKnowledgeDocumentRequest,
        autosave: String? = null,
        session: String? = null,
        fresh: String? = null,
        traceId: String = TraceId.next(),
    ): CreateKnowledgeDocumentData =
        data(send(Routes.updateKnowledgeDocument, path = mapOf("id" to id), query = query("autosave" to autosave, "session" to session, "fresh" to fresh), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateKnowledgeSyncedSource(
        id: String,
        body: UpdateKnowledgeSyncedSourceRequest,
        traceId: String = TraceId.next(),
    ): ListKnowledgeSyncedSourcesDataItem =
        data(send(Routes.updateKnowledgeSyncedSource, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun verifyKnowledgeDocument(
        id: String,
        body: VerifyKnowledgeDocumentRequest,
        traceId: String = TraceId.next(),
    ): ListKnowledgeDocumentsDataItem =
        data(send(Routes.verifyKnowledgeDocument, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun writeDashboardTableRows(
        id: String,
        body: WriteDashboardTableRowsRequest,
        /** A uuid kept until an answer arrives: a row write sent again after a lost answer applies once. */
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): WriteDashboardTableRowsData =
        data(send(Routes.writeDashboardTableRows, path = mapOf("id" to id), body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun assignRole(
        roleId: String,
        body: AssignRoleRequest,
        traceId: String = TraceId.next(),
    ): AssignRoleData =
        data(send(Routes.assignRole, path = mapOf("roleId" to roleId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createInvite(
        body: CreateInviteRequest,
        /** A uuid kept until an answer arrives: a create pressed again after a lost answer runs once. */
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): Unit =
        // The invite link is emailed; an idempotent replay answers nothing else: nothing to read.
        send(Routes.createInvite, body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId).let { }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createRole(
        body: CreateRoleRequest,
        /** A uuid kept until an answer arrives: a create pressed again after a lost answer runs once. */
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): String =
        // The created id only: an idempotent replay answers nothing else; the screen re-reads the row.
        data<CreatedId>(send(Routes.createRole, body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId)).id

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deactivateUser(
        id: String,
        body: DeactivateUserRequest,
        traceId: String = TraceId.next(),
    ): DeactivateUserData =
        data(send(Routes.deactivateUser, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    /**
     * Deactivates [id] leaving the companies and open deals they own without an owner: the
     * body says `accountsTo: null`, which the typed request cannot (its nulls are left out,
     * and an absent field makes the server ask who takes them over).
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun deactivateUserLeavingAccounts(
        id: String,
        traceId: String = TraceId.next(),
    ): DeactivateUserData =
        data(send(Routes.deactivateUser, path = mapOf("id" to id), body = JsonObject(mapOf("accountsTo" to kotlinx.serialization.json.JsonNull)), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteRole(
        roleId: String,
        traceId: String = TraceId.next(),
    ): DeleteRoleData =
        data(send(Routes.deleteRole, path = mapOf("roleId" to roleId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getAdminUser(
        id: String,
        traceId: String = TraceId.next(),
    ): GetAdminUserData =
        data(send(Routes.getAdminUser, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getDimensionCatalog(
        traceId: String = TraceId.next(),
    ): List<GetDimensionCatalogDataItem> =
        data(send(Routes.getDimensionCatalog, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getMediaAnalysisSettings(
        traceId: String = TraceId.next(),
    ): GetMediaAnalysisSettingsData =
        data(send(Routes.getMediaAnalysisSettings, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getOrg(
        traceId: String = TraceId.next(),
    ): GetOrgData =
        data(send(Routes.getOrg, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getRole(
        roleId: String,
        traceId: String = TraceId.next(),
    ): GetRoleData =
        data(send(Routes.getRole, path = mapOf("roleId" to roleId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getScopeCatalog(
        traceId: String = TraceId.next(),
    ): List<GetScopeCatalogDataItem> =
        data(send(Routes.getScopeCatalog, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getUserDimensionGrants(
        userId: String,
        traceId: String = TraceId.next(),
    ): GetUserDimensionGrantsData =
        data(send(Routes.getUserDimensionGrants, path = mapOf("userId" to userId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getUserHiddenApps(
        id: String,
        traceId: String = TraceId.next(),
    ): GetUserHiddenAppsData =
        data(send(Routes.getUserHiddenApps, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getVersionCheck(
        traceId: String = TraceId.next(),
    ): GetVersionCheckData =
        data(send(Routes.getVersionCheck, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun grantRoleDimension(
        roleId: String,
        body: GrantRoleDimensionRequest,
        traceId: String = TraceId.next(),
    ): GrantRoleDimensionData =
        data(send(Routes.grantRoleDimension, path = mapOf("roleId" to roleId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun grantRoleScope(
        roleId: String,
        body: GrantRoleScopeRequest,
        traceId: String = TraceId.next(),
    ): GrantRoleScopeData =
        data(send(Routes.grantRoleScope, path = mapOf("roleId" to roleId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun grantUserDimension(
        userId: String,
        body: GrantUserDimensionRequest,
        traceId: String = TraceId.next(),
    ): GrantUserDimensionData =
        data(send(Routes.grantUserDimension, path = mapOf("userId" to userId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun grantUserScope(
        userId: String,
        body: GrantUserScopeRequest,
        traceId: String = TraceId.next(),
    ): GrantUserScopeData =
        data(send(Routes.grantUserScope, path = mapOf("userId" to userId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listAdminUsers(
        page: String? = null,
        limit: String? = null,
        kind: String? = null,
        traceId: String = TraceId.next(),
    ): ListAdminUsersResponse =
        decode(send(Routes.listAdminUsers, query = query("page" to page, "limit" to limit, "kind" to kind), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listRoles(
        traceId: String = TraceId.next(),
    ): List<ListRolesDataItem> =
        data(send(Routes.listRoles, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun reactivateUser(
        id: String,
        traceId: String = TraceId.next(),
    ): ReactivateUserData =
        data(send(Routes.reactivateUser, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun removeRoleMember(
        roleId: String,
        userId: String,
        traceId: String = TraceId.next(),
    ): RemoveRoleMemberData =
        data(send(Routes.removeRoleMember, path = mapOf("roleId" to roleId, "userId" to userId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun revokeRoleDimension(
        roleId: String,
        dimension: String,
        traceId: String = TraceId.next(),
    ): RevokeUserDimensionData =
        data(send(Routes.revokeRoleDimension, path = mapOf("roleId" to roleId, "dimension" to dimension), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun revokeRoleScope(
        roleId: String,
        scope: String,
        traceId: String = TraceId.next(),
    ): DeleteRoleData =
        data(send(Routes.revokeRoleScope, path = mapOf("roleId" to roleId, "scope" to scope), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun revokeUserDimension(
        userId: String,
        dimension: String,
        traceId: String = TraceId.next(),
    ): RevokeUserDimensionData =
        data(send(Routes.revokeUserDimension, path = mapOf("userId" to userId, "dimension" to dimension), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun revokeUserScope(
        userId: String,
        scope: String,
        traceId: String = TraceId.next(),
    ): RevokeUserDimensionData =
        data(send(Routes.revokeUserScope, path = mapOf("userId" to userId, "scope" to scope), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setUserHiddenApps(
        id: String,
        body: SetUserHiddenAppsRequest,
        traceId: String = TraceId.next(),
    ): GetUserHiddenAppsData =
        data(send(Routes.setUserHiddenApps, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getAiModels(
        traceId: String = TraceId.next(),
    ): GetAiModelsData =
        data(send(Routes.getAiModels, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getCreditBalance(
        traceId: String = TraceId.next(),
    ): GetCreditBalanceData =
        data(send(Routes.getCreditBalance, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getCreditUsage(
        period: String,
        from: String,
        to: String,
        userId: String? = null,
        traceId: String = TraceId.next(),
    ): GetCreditUsageData =
        data(send(Routes.getCreditUsage, query = query("period" to period, "from" to from, "to" to to, "userId" to userId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getHistorySettings(
        traceId: String = TraceId.next(),
    ): GetHistorySettingsData =
        data(send(Routes.getHistorySettings, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getTranscriptionSettings(
        traceId: String = TraceId.next(),
    ): GetTranscriptionSettingsData =
        data(send(Routes.getTranscriptionSettings, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listAiKeys(
        traceId: String = TraceId.next(),
    ): List<ListAiKeysDataItem> =
        data(send(Routes.listAiKeys, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listAvailableModels(
        traceId: String = TraceId.next(),
    ): ListAvailableModelsData =
        data(send(Routes.listAvailableModels, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listCreditTransactions(
        cursor: String? = null,
        limit: String? = null,
        userId: String? = null,
        model: String? = null,
        type: String? = null,
        dateFrom: String? = null,
        dateTo: String? = null,
        traceId: String = TraceId.next(),
    ): ListCreditTransactionsData =
        data(send(Routes.listCreditTransactions, query = query("cursor" to cursor, "limit" to limit, "userId" to userId, "model" to model, "type" to type, "dateFrom" to dateFrom, "dateTo" to dateTo), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setHistorySettings(
        body: SetHistorySettingsRequest,
        traceId: String = TraceId.next(),
    ): GetHistorySettingsData =
        data(send(Routes.setHistorySettings, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setTranscriptionModel(
        body: SetTranscriptionModelRequest,
        traceId: String = TraceId.next(),
    ): GetTranscriptionSettingsData =
        data(send(Routes.setTranscriptionModel, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateAiModels(
        body: UpdateAiModelsRequest,
        traceId: String = TraceId.next(),
    ): UpdateAiModelsData =
        data(send(Routes.updateAiModels, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun archiveAgent(
        agentId: String,
        traceId: String = TraceId.next(),
    ): ArchiveAgentData =
        data(send(Routes.archiveAgent, path = mapOf("agentId" to agentId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createAgent(
        body: CreateAgentRequest,
        /** A uuid kept until an answer arrives: a create pressed again after a lost answer runs once. */
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): String =
        // The created id only: an idempotent replay answers nothing else; the screen re-reads the row.
        data<CreatedId>(send(Routes.createAgent, body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId)).id

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createMemory(
        body: CreateMemoryRequest,
        /** A uuid kept until an answer arrives: a create pressed again after a lost answer runs once. */
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): Unit =
        // An entry is named by its type and name; an idempotent replay carries neither: re-read the list.
        send(Routes.createMemory, body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId).let { }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createRoutine(
        body: CreateRoutineRequest,
        /** A uuid kept until an answer arrives: a create pressed again after a lost answer runs once. */
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): String =
        // The created id only: an idempotent replay answers nothing else; the screen re-reads the row.
        data<CreatedId>(send(Routes.createRoutine, body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId)).id

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createSkill(
        body: CreateSkillRequest,
        /** A uuid kept until an answer arrives: a create pressed again after a lost answer runs once. */
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): String =
        // The created id only: an idempotent replay answers nothing else; the screen re-reads the row.
        data<CreatedId>(send(Routes.createSkill, body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId)).id

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteMemory(
        type: String,
        name: String,
        traceId: String = TraceId.next(),
    ): Unit =
        send(Routes.deleteMemory, path = mapOf("type" to type, "name" to name), traceId = traceId).let { }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteRoutine(
        id: String,
        traceId: String = TraceId.next(),
    ): Unit =
        send(Routes.deleteRoutine, path = mapOf("id" to id), traceId = traceId).let { }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteSkill(
        id: String,
        traceId: String = TraceId.next(),
    ): Unit =
        send(Routes.deleteSkill, path = mapOf("id" to id), traceId = traceId).let { }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun forkSkill(
        id: String,
        body: ForkSkillRequest,
        traceId: String = TraceId.next(),
    ): CreateSkillData =
        data(send(Routes.forkSkill, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getAgent(
        agentId: String,
        traceId: String = TraceId.next(),
    ): GetAgentData =
        data(send(Routes.getAgent, path = mapOf("agentId" to agentId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getAgentActivity(
        agentId: String,
        before: String? = null,
        limit: String? = null,
        traceId: String = TraceId.next(),
    ): List<GetAgentActivityDataItem> =
        data(send(Routes.getAgentActivity, path = mapOf("agentId" to agentId), query = query("before" to before, "limit" to limit), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getAgentDefinition(
        agentId: String,
        traceId: String = TraceId.next(),
    ): GetAgentDefinitionData =
        data(send(Routes.getAgentDefinition, path = mapOf("agentId" to agentId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getAgentKnowledge(
        agentId: String,
        traceId: String = TraceId.next(),
    ): List<GetAgentKnowledgeDataItem> =
        data(send(Routes.getAgentKnowledge, path = mapOf("agentId" to agentId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getAgentMemoryTree(
        agentId: String,
        traceId: String = TraceId.next(),
    ): GetAgentMemoryTreeData =
        data(send(Routes.getAgentMemoryTree, path = mapOf("agentId" to agentId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getAgentSettings(
        agentId: String,
        traceId: String = TraceId.next(),
    ): CreateAgentData =
        data(send(Routes.getAgentSettings, path = mapOf("agentId" to agentId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getAppSkill(
        app: String,
        name: String,
        traceId: String = TraceId.next(),
    ): GetAppSkillData =
        data(send(Routes.getAppSkill, path = mapOf("app" to app, "name" to name), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listAgents(
        traceId: String = TraceId.next(),
    ): List<ListAgentsDataItem> =
        data(send(Routes.listAgents, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listAppSkills(
        traceId: String = TraceId.next(),
    ): List<ListAppSkillsDataItem> =
        data(send(Routes.listAppSkills, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listMemories(
        traceId: String = TraceId.next(),
    ): List<ListMemoriesDataItem> =
        data(send(Routes.listMemories, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listRoutineEvents(
        traceId: String = TraceId.next(),
    ): List<ListRoutineEventsDataItem> =
        data(send(Routes.listRoutineEvents, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listRoutineScopeOptions(
        traceId: String = TraceId.next(),
    ): List<GetScopeCatalogDataItem> =
        data(send(Routes.listRoutineScopeOptions, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listRoutineTemplates(
        traceId: String = TraceId.next(),
    ): List<ListRoutineTemplatesDataItem> =
        data(send(Routes.listRoutineTemplates, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listRoutines(
        visibility: String? = null,
        ownerAgentId: String? = null,
        includeLastRun: String? = null,
        traceId: String = TraceId.next(),
    ): List<ListRoutinesDataItem> =
        data(send(Routes.listRoutines, query = query("visibility" to visibility, "ownerAgentId" to ownerAgentId, "includeLastRun" to includeLastRun), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listSkills(
        ownerAgentId: String? = null,
        traceId: String = TraceId.next(),
    ): List<ListSkillsDataItem> =
        data(send(Routes.listSkills, query = query("ownerAgentId" to ownerAgentId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun searchAgents(
        q: String? = null,
        traceId: String = TraceId.next(),
    ): SearchAgentsData =
        data(send(Routes.searchAgents, query = query("q" to q), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun toggleAppSkill(
        app: String,
        name: String,
        body: ToggleAppSkillRequest,
        traceId: String = TraceId.next(),
    ): ToggleAppSkillData =
        data(send(Routes.toggleAppSkill, path = mapOf("app" to app, "name" to name), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateAgent(
        agentId: String,
        body: UpdateAgentRequest,
        traceId: String = TraceId.next(),
    ): CreateAgentData =
        data(send(Routes.updateAgent, path = mapOf("agentId" to agentId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateMemory(
        type: String,
        name: String,
        body: UpdateMemoryRequest,
        traceId: String = TraceId.next(),
    ): ListMemoriesDataItem =
        data(send(Routes.updateMemory, path = mapOf("type" to type, "name" to name), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateRoutine(
        id: String,
        body: UpdateRoutineRequest,
        traceId: String = TraceId.next(),
    ): CreateRoutineData =
        data(send(Routes.updateRoutine, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateSkill(
        id: String,
        body: UpdateSkillRequest,
        traceId: String = TraceId.next(),
    ): CreateSkillData =
        data(send(Routes.updateSkill, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun abortImportUpload(
        id: String,
        traceId: String = TraceId.next(),
    ): AbortImportUploadData =
        data(send(Routes.abortImportUpload, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun completeImportUpload(
        id: String,
        traceId: String = TraceId.next(),
    ): AbortImportUploadData =
        data(send(Routes.completeImportUpload, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createImportUpload(
        body: CreateImportUploadRequest,
        /** A uuid kept until an answer arrives: a create pressed again after a lost answer runs once. */
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): CreateImportUploadData {
        val answer = send(Routes.createImportUpload, body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId)
        // An idempotent replay answers the id only: the upload as the server holds it, without part URLs.
        val full = runCatching { data<CreateImportUploadData>(answer) }.getOrNull()
        if (full != null) return full
        val held = getImportUpload(data<CreatedId>(answer).id, traceId)
        return CreateImportUploadData(
            expiresAt = held.expiresAt, fileId = held.fileId, filename = held.filename, id = held.id, mimeType = held.mimeType,
            mode = held.mode, partCount = held.partCount, partSize = held.partSize, parts = null, size = held.size,
            status = held.status, uploadUrl = null,
        )
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getImport(
        id: String,
        traceId: String = TraceId.next(),
    ): ListImportsDataItem =
        data(send(Routes.getImport, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getImportUpload(
        id: String,
        traceId: String = TraceId.next(),
    ): GetImportUploadData =
        data(send(Routes.getImportUpload, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getImportUploadConfig(
        traceId: String = TraceId.next(),
    ): GetImportUploadConfigData =
        data(send(Routes.getImportUploadConfig, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getOrgExportDownload(
        id: String,
        traceId: String = TraceId.next(),
    ): GetOrgExportDownloadData =
        data(send(Routes.getOrgExportDownload, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listImportKinds(
        traceId: String = TraceId.next(),
    ): List<ListImportKindsDataItem> =
        data(send(Routes.listImportKinds, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listImportTransforms(
        traceId: String = TraceId.next(),
    ): List<ListImportTransformsDataItem> =
        data(send(Routes.listImportTransforms, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listImports(
        previews: String? = null,
        approvalRequestId: String? = null,
        traceId: String = TraceId.next(),
    ): List<ListImportsDataItem> =
        data(send(Routes.listImports, query = query("previews" to previews, "approvalRequestId" to approvalRequestId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listOrgExports(
        traceId: String = TraceId.next(),
    ): List<ListOrgExportsDataItem> =
        data(send(Routes.listOrgExports, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun previewImport(
        body: PreviewImportRequest,
        traceId: String = TraceId.next(),
    ): PreviewImportData =
        data(send(Routes.previewImport, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun signImportUploadParts(
        id: String,
        body: SignImportUploadPartsRequest,
        traceId: String = TraceId.next(),
    ): SignImportUploadPartsData =
        data(send(Routes.signImportUploadParts, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun startImport(
        body: StartImportRequest,
        traceId: String = TraceId.next(),
    ): ListImportsDataItem =
        data(send(Routes.startImport, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun startImportPreview(
        id: String,
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): StartImportPreviewData =
        data(send(Routes.startImportPreview, path = mapOf("id" to id), headers = idempotencyHeaders(idempotencyKey), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun startOrgExport(
        /** A uuid kept until an answer arrives: a create pressed again after a lost answer runs once. */
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): String =
        // The created id only: an idempotent replay answers nothing else; the list is re-read.
        data<CreatedId>(send(Routes.startOrgExport, headers = idempotencyHeaders(idempotencyKey), traceId = traceId)).id

    @Throws(ApiError::class, CancellationException::class)
    suspend fun undoImport(
        id: String,
        traceId: String = TraceId.next(),
    ): UndoImportData =
        data(send(Routes.undoImport, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun archiveDocumentTemplate(
        id: String,
        traceId: String = TraceId.next(),
    ): GetDocumentTemplateData =
        data(send(Routes.archiveDocumentTemplate, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createDocumentTemplateRule(
        body: CreateDocumentTemplateRuleRequest,
        traceId: String = TraceId.next(),
    ): ListDocumentTemplateRulesDataItem =
        data(send(Routes.createDocumentTemplateRule, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteDocumentTemplateRule(
        id: String,
        traceId: String = TraceId.next(),
    ): ListDocumentTemplateRulesDataItem =
        data(send(Routes.deleteDocumentTemplateRule, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getDocumentTemplate(
        id: String,
        traceId: String = TraceId.next(),
    ): GetDocumentTemplateData =
        data(send(Routes.getDocumentTemplate, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getDocumentTemplateRule(
        id: String,
        traceId: String = TraceId.next(),
    ): ListDocumentTemplateRulesDataItem =
        data(send(Routes.getDocumentTemplateRule, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getMcpConnectInfo(
        traceId: String = TraceId.next(),
    ): GetMcpConnectInfoData =
        data(send(Routes.getMcpConnectInfo, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listDocumentRecordTypes(
        traceId: String = TraceId.next(),
    ): List<ListDocumentRecordTypesDataItem> =
        data(send(Routes.listDocumentRecordTypes, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listDocumentTemplateRules(
        recordType: String? = null,
        traceId: String = TraceId.next(),
    ): List<ListDocumentTemplateRulesDataItem> =
        data(send(Routes.listDocumentTemplateRules, query = query("recordType" to recordType), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listDocumentTemplates(
        recordType: String? = null,
        kind: String? = null,
        traceId: String = TraceId.next(),
    ): List<ListDocumentTemplatesDataItem> =
        data(send(Routes.listDocumentTemplates, query = query("recordType" to recordType, "kind" to kind), traceId = traceId))

    /** The enabled templates of one app record type (an add-on frame's `listDocumentTemplates`). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun listRecordDocumentTemplates(
        app: String,
        entity: String,
        traceId: String = TraceId.next(),
    ): List<ListDocumentTemplatesDataItem> =
        data(send(Routes.listRecordDocumentTemplates, query = query("app" to app, "entity" to entity), traceId = traceId))

    /** Fills templates from one app record (an add-on frame's `printDocuments`). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun printRecordDocuments(
        body: PrintRecordDocumentsRequest,
        traceId: String = TraceId.next(),
    ): PrintRecordDocumentsData =
        data(send(Routes.printRecordDocuments, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun previewDocumentTemplate(
        id: String,
        body: PreviewDocumentTemplateRequest,
        traceId: String = TraceId.next(),
    ): PreviewDocumentTemplateData =
        data(send(Routes.previewDocumentTemplate, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun revokeComputer(
        id: String,
        traceId: String = TraceId.next(),
    ): RevokeComputerData =
        data(send(Routes.revokeComputer, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateDocumentTemplateRule(
        id: String,
        body: UpdateDocumentTemplateRuleRequest,
        traceId: String = TraceId.next(),
    ): ListDocumentTemplateRulesDataItem =
        data(send(Routes.updateDocumentTemplateRule, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun disconnectConnectionAccount(
        id: String,
        traceId: String = TraceId.next(),
    ): DisconnectConnectionAccountData =
        data(send(Routes.disconnectConnectionAccount, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getOrgUsage(
        traceId: String = TraceId.next(),
    ): GetOrgUsageData =
        data(send(Routes.getOrgUsage, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listConnectionAccounts(
        appName: String,
        connectionName: String,
        traceId: String = TraceId.next(),
    ): List<ListConnectionAccountsDataItem> =
        data(send(Routes.listConnectionAccounts, path = mapOf("appName" to appName, "connectionName" to connectionName), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listMcpClientConnections(
        traceId: String = TraceId.next(),
    ): List<ListMcpClientConnectionsDataItem> =
        data(send(Routes.listMcpClientConnections, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun revokeMcpClientConnection(
        id: String,
        traceId: String = TraceId.next(),
    ): RevokeMcpClientConnectionData =
        data(send(Routes.revokeMcpClientConnection, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun saveConnectionCredentials(
        appName: String,
        connectionName: String,
        body: SaveConnectionCredentialsRequest,
        traceId: String = TraceId.next(),
    ): SaveConnectionCredentialsData =
        data(send(Routes.saveConnectionCredentials, path = mapOf("appName" to appName, "connectionName" to connectionName), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setMediaAnalysisSettings(
        body: SetMediaAnalysisSettingsRequest,
        traceId: String = TraceId.next(),
    ): GetMediaAnalysisSettingsData =
        data(send(Routes.setMediaAnalysisSettings, body = encode(body), traceId = traceId))

    // ---- P5 contract, part two: knowledge links and synced sources, files, agents,
    // ---- admin, workspace apps, connections, app catalogue, MCP servers, AI settings

    /** Takes an [idempotencyKey]: one per user intent, reused on retry. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun createKnowledgeSourceLink(
        body: CreateKnowledgeSourceLinkRequest,
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): CreateKnowledgeSourceLinkResponse =
        decode(send(Routes.createKnowledgeSourceLink, body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId))

    /** Takes an [idempotencyKey]: one per user intent, reused on retry. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun createKnowledgeSyncedSource(
        body: CreateKnowledgeSyncedSourceRequest,
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): CreateKnowledgeSyncedSourceResponse =
        decode(send(Routes.createKnowledgeSyncedSource, body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId))

    /** Takes an [idempotencyKey]: one per user intent, reused on retry. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun runKnowledgeSyncedSourceNow(
        id: String,
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): RunKnowledgeSyncedSourceNowResponse =
        decode(send(Routes.runKnowledgeSyncedSourceNow, path = mapOf("id" to id), headers = idempotencyHeaders(idempotencyKey), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listFiles(
        app: String? = null,
        entityType: String? = null,
        entityId: String? = null,
        limit: String? = null,
        offset: String? = null,
        traceId: String = TraceId.next(),
    ): ListFilesResponse =
        decode(send(Routes.listFiles, query = query("app" to app, "entityType" to entityType, "entityId" to entityId, "limit" to limit, "offset" to offset), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getFileDelivery(
        traceId: String = TraceId.next(),
    ): GetFileDeliveryResponse =
        decode(send(Routes.getFileDelivery, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun moveFilesToParent(
        body: MoveFilesToParentRequest,
        traceId: String = TraceId.next(),
    ): MoveFilesToParentResponse =
        decode(send(Routes.moveFilesToParent, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun enableRoutineTemplate(
        app: String,
        key: String,
        body: EnableRoutineTemplateRequest,
        traceId: String = TraceId.next(),
    ): EnableRoutineTemplateResponse =
        decode(send(Routes.enableRoutineTemplate, path = mapOf("app" to app, "key" to key), body = encode(body), traceId = traceId))

    /** Takes an [idempotencyKey]: one per user intent, reused on retry. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun runRoutineNow(
        id: String,
        body: RunRoutineNowRequest,
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): RunRoutineNowResponse =
        decode(send(Routes.runRoutineNow, path = mapOf("id" to id), body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listRoutineRuns(
        id: String,
        before: String? = null,
        limit: String? = null,
        traceId: String = TraceId.next(),
    ): ListRoutineRunsResponse =
        decode(send(Routes.listRoutineRuns, path = mapOf("id" to id), query = query("before" to before, "limit" to limit), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getRoutineRunTranscript(
        id: String,
        runId: String,
        traceId: String = TraceId.next(),
    ): GetRoutineRunTranscriptResponse =
        decode(send(Routes.getRoutineRunTranscript, path = mapOf("id" to id, "runId" to runId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun removeAgentAvatar(
        agentId: String,
        traceId: String = TraceId.next(),
    ): RemoveAgentAvatarResponse =
        decode(send(Routes.removeAgentAvatar, path = mapOf("agentId" to agentId), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setAgentAvatar(
        agentId: String,
        bytes: ByteArray,
        contentType: String,
        traceId: String = TraceId.next(),
    ): SetAgentAvatarResponse =
        decode(send(Routes.setAgentAvatar, path = mapOf("agentId" to agentId), bytes = bytes to contentType, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getAgentMemoryFile(
        agentId: String,
        path: String? = null,
        traceId: String = TraceId.next(),
    ): GetAgentMemoryFileResponse =
        decode(send(Routes.getAgentMemoryFile, path = mapOf("agentId" to agentId), query = query("path" to path), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateAgentMemoryFile(
        agentId: String,
        body: UpdateAgentMemoryFileRequest,
        traceId: String = TraceId.next(),
    ): UpdateAgentMemoryFileResponse =
        decode(send(Routes.updateAgentMemoryFile, path = mapOf("agentId" to agentId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun forgetAgentConversation(
        agentId: String,
        body: ForgetAgentConversationRequest,
        traceId: String = TraceId.next(),
    ): ForgetAgentConversationResponse =
        decode(send(Routes.forgetAgentConversation, path = mapOf("agentId" to agentId), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun searchAgentMemory(
        agentId: String,
        q: String? = null,
        limit: String? = null,
        traceId: String = TraceId.next(),
    ): SearchAgentMemoryResponse =
        decode(send(Routes.searchAgentMemory, path = mapOf("agentId" to agentId), query = query("q" to q, "limit" to limit), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getLiaisonTeamSettings(
        traceId: String = TraceId.next(),
    ): GetLiaisonTeamSettingsResponse =
        decode(send(Routes.getLiaisonTeamSettings, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setLiaisonTeamSettings(
        body: SetLiaisonTeamSettingsRequest,
        traceId: String = TraceId.next(),
    ): SetLiaisonTeamSettingsResponse =
        decode(send(Routes.setLiaisonTeamSettings, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getSystemHealth(
        traceId: String = TraceId.next(),
    ): GetSystemHealthResponse =
        decode(send(Routes.getSystemHealth, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun renameAdminUser(
        id: String,
        body: RenameAdminUserRequest,
        traceId: String = TraceId.next(),
    ): RenameAdminUserResponse =
        decode(send(Routes.renameAdminUser, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun mergeImportedUser(
        id: String,
        body: MergeImportedUserRequest,
        traceId: String = TraceId.next(),
    ): MergeImportedUserResponse =
        decode(send(Routes.mergeImportedUser, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listExportableApps(
        traceId: String = TraceId.next(),
    ): ListExportableAppsResponse =
        decode(send(Routes.listExportableApps, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateOrg(
        body: UpdateOrgRequest,
        traceId: String = TraceId.next(),
    ): UpdateOrgResponse =
        decode(send(Routes.updateOrg, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listOrgApps(
        traceId: String = TraceId.next(),
    ): ListOrgAppsResponse =
        decode(send(Routes.listOrgApps, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setOrgAppAccess(
        app: String,
        body: SetOrgAppAccessRequest,
        traceId: String = TraceId.next(),
    ): SetOrgAppAccessResponse =
        decode(send(Routes.setOrgAppAccess, path = mapOf("app" to app), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun disableOrgApp(
        app: String,
        traceId: String = TraceId.next(),
    ): DisableOrgAppResponse =
        decode(send(Routes.disableOrgApp, path = mapOf("app" to app), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun enableOrgApp(
        app: String,
        traceId: String = TraceId.next(),
    ): EnableOrgAppResponse =
        decode(send(Routes.enableOrgApp, path = mapOf("app" to app), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun removeOrgApp(
        app: String,
        traceId: String = TraceId.next(),
    ): RemoveOrgAppResponse =
        decode(send(Routes.removeOrgApp, path = mapOf("app" to app), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun redeemConnectionHandoff(
        body: RedeemConnectionHandoffRequest,
        traceId: String = TraceId.next(),
    ): RedeemConnectionHandoffResponse =
        decode(send(Routes.redeemConnectionHandoff, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun authorizeConnection(
        appName: String,
        connectionName: String,
        body: AuthorizeConnectionRequest,
        traceId: String = TraceId.next(),
    ): AuthorizeConnectionResponse =
        decode(send(Routes.authorizeConnection, path = mapOf("appName" to appName, "connectionName" to connectionName), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getConnectionOAuthClient(
        appName: String,
        connectionName: String,
        traceId: String = TraceId.next(),
    ): GetConnectionOAuthClientResponse =
        decode(send(Routes.getConnectionOAuthClient, path = mapOf("appName" to appName, "connectionName" to connectionName), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setConnectionOAuthClient(
        appName: String,
        connectionName: String,
        body: SetConnectionOAuthClientRequest,
        traceId: String = TraceId.next(),
    ): SetConnectionOAuthClientResponse =
        decode(send(Routes.setConnectionOAuthClient, path = mapOf("appName" to appName, "connectionName" to connectionName), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun reconcileConnection(
        appName: String,
        connectionName: String,
        traceId: String = TraceId.next(),
    ): ReconcileConnectionResponse =
        decode(send(Routes.reconcileConnection, path = mapOf("appName" to appName, "connectionName" to connectionName), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listAppCatalog(
        traceId: String = TraceId.next(),
    ): ListAppCatalogResponse =
        decode(send(Routes.listAppCatalog, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listAppCatalogConnections(
        traceId: String = TraceId.next(),
    ): ListAppCatalogConnectionsResponse =
        decode(send(Routes.listAppCatalogConnections, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listAppDimensions(
        traceId: String = TraceId.next(),
    ): ListAppDimensionsResponse =
        decode(send(Routes.listAppDimensions, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listAppDimensionValues(
        dimensionKey: String,
        traceId: String = TraceId.next(),
    ): ListAppDimensionValuesResponse =
        decode(send(Routes.listAppDimensionValues, path = mapOf("dimensionKey" to dimensionKey), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listEnabledAppFeatures(
        traceId: String = TraceId.next(),
    ): ListEnabledAppFeaturesResponse =
        decode(send(Routes.listEnabledAppFeatures, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listAppConnectionViews(
        appName: String,
        traceId: String = TraceId.next(),
    ): ListAppConnectionViewsResponse =
        decode(send(Routes.listAppConnectionViews, path = mapOf("appName" to appName), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listAppAdminFeatures(
        appName: String,
        traceId: String = TraceId.next(),
    ): ListAppAdminFeaturesResponse =
        decode(send(Routes.listAppAdminFeatures, path = mapOf("appName" to appName), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listMcpManagerConnections(
        traceId: String = TraceId.next(),
    ): ListMcpManagerConnectionsResponse =
        decode(send(Routes.listMcpManagerConnections, traceId = traceId))

    /** Takes an [idempotencyKey]: one per user intent, reused on retry. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun createMcpManagerConnection(
        body: CreateMcpManagerConnectionRequest,
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): CreateMcpManagerConnectionResponse =
        decode(send(Routes.createMcpManagerConnection, body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteMcpManagerConnection(
        id: String,
        traceId: String = TraceId.next(),
    ): DeleteMcpManagerConnectionResponse =
        decode(send(Routes.deleteMcpManagerConnection, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getMcpManagerConnection(
        id: String,
        traceId: String = TraceId.next(),
    ): GetMcpManagerConnectionResponse =
        decode(send(Routes.getMcpManagerConnection, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateMcpManagerConnection(
        id: String,
        body: UpdateMcpManagerConnectionRequest,
        traceId: String = TraceId.next(),
    ): UpdateMcpManagerConnectionResponse =
        decode(send(Routes.updateMcpManagerConnection, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getMcpManagerConnectionAccess(
        id: String,
        traceId: String = TraceId.next(),
    ): GetMcpManagerConnectionAccessResponse =
        decode(send(Routes.getMcpManagerConnectionAccess, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setMcpManagerConnectionAccess(
        id: String,
        body: SetMcpManagerConnectionAccessRequest,
        traceId: String = TraceId.next(),
    ): SetMcpManagerConnectionAccessResponse =
        decode(send(Routes.setMcpManagerConnectionAccess, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listMcpManagerConnectionAudit(
        id: String,
        from: String? = null,
        to: String? = null,
        decision: String? = null,
        limit: String? = null,
        traceId: String = TraceId.next(),
    ): ListMcpManagerConnectionAuditResponse =
        decode(send(Routes.listMcpManagerConnectionAudit, path = mapOf("id" to id), query = query("from" to from, "to" to to, "decision" to decision, "limit" to limit), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun disableMcpManagerConnection(
        id: String,
        traceId: String = TraceId.next(),
    ): DisableMcpManagerConnectionResponse =
        decode(send(Routes.disableMcpManagerConnection, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun enableMcpManagerConnection(
        id: String,
        traceId: String = TraceId.next(),
    ): EnableMcpManagerConnectionResponse =
        decode(send(Routes.enableMcpManagerConnection, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun startMcpManagerOAuth(
        id: String,
        body: StartMcpManagerOAuthRequest,
        traceId: String = TraceId.next(),
    ): StartMcpManagerOAuthResponse =
        decode(send(Routes.startMcpManagerOAuth, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listMcpManagerToolPolicies(
        id: String,
        traceId: String = TraceId.next(),
    ): ListMcpManagerToolPoliciesResponse =
        decode(send(Routes.listMcpManagerToolPolicies, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setMcpManagerToolPolicy(
        id: String,
        body: SetMcpManagerToolPolicyRequest,
        traceId: String = TraceId.next(),
    ): SetMcpManagerToolPolicyResponse =
        decode(send(Routes.setMcpManagerToolPolicy, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setMcpManagerToolPolicies(
        id: String,
        body: SetMcpManagerToolPoliciesRequest,
        traceId: String = TraceId.next(),
    ): SetMcpManagerToolPoliciesResponse =
        decode(send(Routes.setMcpManagerToolPolicies, path = mapOf("id" to id), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun testMcpManagerConnection(
        id: String,
        traceId: String = TraceId.next(),
    ): TestMcpManagerConnectionResponse =
        decode(send(Routes.testMcpManagerConnection, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listMcpManagerConnectionTools(
        id: String,
        traceId: String = TraceId.next(),
    ): ListMcpManagerConnectionToolsResponse =
        decode(send(Routes.listMcpManagerConnectionTools, path = mapOf("id" to id), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getMcpManagerConnectionUsage(
        id: String,
        window: String? = null,
        traceId: String = TraceId.next(),
    ): GetMcpManagerConnectionUsageResponse =
        decode(send(Routes.getMcpManagerConnectionUsage, path = mapOf("id" to id), query = query("window" to window), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun redeemMcpManagerOAuthHandoff(
        body: RedeemMcpManagerOAuthHandoffRequest,
        traceId: String = TraceId.next(),
    ): RedeemMcpManagerOAuthHandoffResponse =
        decode(send(Routes.redeemMcpManagerOAuthHandoff, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun probeMcpServer(
        body: ProbeMcpServerRequest,
        traceId: String = TraceId.next(),
    ): ProbeMcpServerResponse =
        decode(send(Routes.probeMcpServer, body = encode(body), traceId = traceId))

    /** Takes an [idempotencyKey]: one per user intent, reused on retry. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun saveAiKey(
        body: SaveAiKeyRequest,
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): SaveAiKeyResponse =
        decode(send(Routes.saveAiKey, body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteAiKey(
        provider: String,
        traceId: String = TraceId.next(),
    ): Unit =
        send(Routes.deleteAiKey, path = mapOf("provider" to provider), traceId = traceId).let { }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun revalidateAiKey(
        provider: String,
        traceId: String = TraceId.next(),
    ): RevalidateAiKeyResponse =
        decode(send(Routes.revalidateAiKey, path = mapOf("provider" to provider), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun removeAiModel(
        key: String,
        traceId: String = TraceId.next(),
    ): Unit =
        send(Routes.removeAiModel, path = mapOf("key" to key), traceId = traceId).let { }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun listOpenRouterCatalogue(
        q: String? = null,
        toolsOnly: String? = null,
        traceId: String = TraceId.next(),
    ): ListOpenRouterCatalogueResponse =
        decode(send(Routes.listOpenRouterCatalogue, query = query("q" to q, "toolsOnly" to toolsOnly), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun addOpenRouterModel(
        body: AddOpenRouterModelRequest,
        traceId: String = TraceId.next(),
    ): AddOpenRouterModelResponse =
        decode(send(Routes.addOpenRouterModel, body = encode(body), traceId = traceId))

    /** Takes an [idempotencyKey]: one per user intent, reused on retry. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun addAiServer(
        body: AddAiServerRequest,
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): AddAiServerResponse =
        decode(send(Routes.addAiServer, body = encode(body), headers = idempotencyHeaders(idempotencyKey), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun removeAiServer(
        id: String,
        traceId: String = TraceId.next(),
    ): Unit =
        send(Routes.removeAiServer, path = mapOf("id" to id), traceId = traceId).let { }

    /**
     * `PATCH /api/settings/ai/models` with [field] (`autoModelKey`, `defaultReasoningLevel`) sent as
     * an explicit null: Auto back to the cheapest model, the reasoning level back to the built-in
     * default. The typed request leaves nulls out, which would change nothing.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun clearAiModelsSetting(
        field: String,
        traceId: String = TraceId.next(),
    ): UpdateAiModelsData =
        data(send(Routes.updateAiModels, body = JsonObject(mapOf(field to kotlinx.serialization.json.JsonNull)), traceId = traceId))

    /** `PATCH /api/settings/ai/history` with `budgetTokens: null`: the server's default budget again. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun resetHistoryBudget(
        traceId: String = TraceId.next(),
    ): GetHistorySettingsData =
        data(send(Routes.setHistorySettings, body = JsonObject(mapOf("budgetTokens" to kotlinx.serialization.json.JsonNull)), traceId = traceId))

    /** One logical call: bearer (refresh on 401, once), 426, 429 (once), typed errors. */
    private suspend fun send(
        route: RouteSpec,
        path: Map<String, String> = emptyMap(),
        query: List<Pair<String, String>> = emptyList(),
        body: JsonElement? = null,
        bytes: Pair<ByteArray, String>? = null,
        /** A multipart/form-data body (text fields and one file part), instead of [body] or [bytes]. */
        form: FormBody? = null,
        receipt: String? = null,
        /** Extra request headers (a call chunk's device, sequence and timing). */
        headers: Map<String, String> = emptyMap(),
        /** The route answers raw bytes (contract `binaryResponse`), not the JSON envelope. */
        binary: Boolean = false,
        traceId: String,
    ): Answer {
        val url = url(route, path, query)
        var bearer: String? =
            when (route.auth) {
                RouteAuth.BEARER -> auth.accessToken(refresher, traceId)
                RouteAuth.RECEIPT -> receipt
                RouteAuth.NONE -> null
            }
        var refreshed = false
        var rateRetried = false
        while (true) {
            val started = TimeSource.Monotonic.markNow()
            logger.log(LogLevel.DEBUG, "→ ${route.method} ${route.path}", traceId)
            val response: HttpResponse =
                try {
                    http.request(url) { build(route, bearer, body, bytes, traceId, headers, accept = if (binary) "*/*" else "application/json", form = form) }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Throwable) {
                    logger.log(LogLevel.WARN, "✗ ${route.method} ${route.path}: unreachable (${e::class.simpleName})", traceId)
                    throw ApiError.Offline(traceId, e)
                }
            val status = response.status.value
            logger.log(LogLevel.DEBUG, "← $status ${route.method} ${route.path} (${started.elapsedNow().inWholeMilliseconds} ms)", traceId)
            when {
                status in route.successStatuses && binary ->
                    return Answer(status, "", traceId, response.bodyAsBytes(), response.headers[HttpHeaders.ContentType])
                status in route.successStatuses -> return Answer(status, response.bodyAsText(), traceId)
                status == 401 && route.auth == RouteAuth.BEARER && !refreshed -> {
                    refreshed = true
                    bearer = auth.refreshAfterRejected(bearer, refresher, traceId)
                }
                status == 429 && !rateRetried -> {
                    val wait = retryAfterSeconds(response) ?: retryPolicy.defaultRetryAfterSeconds
                    if (wait > retryPolicy.maxAutoRetryAfterSeconds) throw ApiError.RateLimited(wait, traceId, errorCode(response))
                    logger.log(LogLevel.INFO, "429 ${route.path}: retrying in $wait s", traceId)
                    rateRetried = true
                    delay(wait * 1000)
                }
                else -> fail(route, response, traceId)
            }
        }
    }

    private suspend fun fail(route: RouteSpec, response: HttpResponse, traceId: String): Nothing {
        val status = response.status.value
        val text = response.bodyAsText()
        // A field this build cannot read (a new `workspaceDeletion` timing) must not lose
        // the code and message: decode them alone then.
        val envelope = runCatching { ContractJson.decodeFromString(ErrorEnvelope.serializer(), text).error }.getOrNull()
            ?: runCatching { minimalError(text) }.getOrNull()
        val message = envelope?.message ?: response.status.description
        if (status == 426) {
            updateRequired.value = ClientUpdateRequired(envelope?.minimum, message)
            logger.log(LogLevel.WARN, "426 ${route.path}: client update required (minimum ${envelope?.minimum})", traceId)
            throw ApiError.ClientUpdateRequired(envelope?.minimum, message, traceId)
        }
        if (status == 429) throw ApiError.RateLimited(retryAfterSeconds(response), traceId, envelope?.code)
        logger.log(LogLevel.INFO, "$status ${route.method} ${route.path}: ${envelope?.code ?: "error"}", traceId)
        if (status == 403 && envelope?.code == ORG_SUSPENDED_CODE && suspension.value == null) {
            suspension.value = suspensionFrom(text)
        }
        val timing = when (val w = envelope?.workspaceDeletion) {
            is ErrorEnvelopeErrorWorkspaceDeletionDeferred -> WorkspaceDeletionTiming.Deferred(w.afterDays.toInt())
            ErrorEnvelopeErrorWorkspaceDeletionImmediate -> WorkspaceDeletionTiming.Immediate
            null -> null
        }
        throw ApiError.Http(status, envelope?.code, message, traceId, timing, errorDetails(text))
    }

    /** `error.accessUntil` and `error.contact` of an `org_suspended` refusal; unknown shapes give nulls. */
    private fun suspensionFrom(text: String): OrgSuspension {
        val error = runCatching { ContractJson.parseToJsonElement(text).jsonObject["error"]?.jsonObject }.getOrNull()
        fun field(name: String): String? = (error?.get(name) as? JsonPrimitive)?.takeIf { it.isString }?.content
        return OrgSuspension(accessUntil = field("accessUntil"), contact = field("contact"))
    }

    /** `error.details`' text values (a refusal naming who holds an account), else none. */
    private fun errorDetails(text: String): Map<String, String> =
        runCatching {
            val details = ContractJson.parseToJsonElement(text).jsonObject["error"]?.jsonObject?.get("details") as? JsonObject
            details?.entries?.mapNotNull { (k, v) -> (v as? JsonPrimitive)?.takeIf { it.isString }?.let { k to it.content } }?.toMap()
        }.getOrNull().orEmpty()

    /** The refusal's `error.code`, when its body has one. */
    private suspend fun errorCode(response: HttpResponse): String? =
        runCatching { minimalError(response.bodyAsText())?.code }.getOrNull()

    /** `error.code` and `error.message` of an envelope whose other fields do not decode. */
    private fun minimalError(text: String): ErrorEnvelopeError? {
        val error = ContractJson.parseToJsonElement(text).jsonObject["error"]?.jsonObject ?: return null
        val message = (error["message"] as? JsonPrimitive)?.contentOrNull ?: return null
        return ErrorEnvelopeError(code = (error["code"] as? JsonPrimitive)?.contentOrNull, message = message)
    }

    private fun HttpRequestBuilder.build(
        route: RouteSpec,
        bearer: String?,
        body: JsonElement?,
        bytes: Pair<ByteArray, String>?,
        traceId: String,
        headers: Map<String, String> = emptyMap(),
        accept: String = "application/json",
        form: FormBody? = null,
    ) {
        method = HttpMethod.parse(route.method)
        for ((name, value) in nativeHeaders(traceId)) header(name, value)
        for ((name, value) in headers) header(name, value)
        header(HttpHeaders.Accept, accept)
        if (bearer != null) header(HttpHeaders.Authorization, "Bearer $bearer")
        if (body != null) setBody(TextContent(ContractJson.encodeToString(JsonElement.serializer(), body), ContentType.Application.Json))
        // A route whose body is a file (dictation audio): the bytes with their own type.
        if (bytes != null) setBody(ByteArrayContent(bytes.first, ContentType.parse(bytes.second)))
        // A route that reads a multipart form: text fields, then the file part (a filename makes
        // it a file, not a text field, on the server's parser). Built per attempt: a retry resends it.
        if (form != null) {
            setBody(
                MultiPartFormDataContent(
                    formData {
                        for ((name, value) in form.fields) append(name, value)
                        append(
                            form.fileField,
                            form.file,
                            Headers.build {
                                append(HttpHeaders.ContentType, form.fileType)
                                append(HttpHeaders.ContentDisposition, "filename=\"${form.fileField}\"")
                            },
                        )
                    },
                ),
            )
        }
    }

    private fun url(route: RouteSpec, path: Map<String, String>, query: List<Pair<String, String>>): String {
        var p = route.path
        for ((name, value) in path) p = p.replace("{$name}", value.encodeURLPathPart())
        require(!p.contains('{')) { "Missing path parameter in ${route.path}" }
        val builder = URLBuilder().takeFrom(server.origin + p)
        for ((name, value) in query) builder.parameters.append(name, value)
        return builder.buildString()
    }

    private fun retryAfterSeconds(response: HttpResponse): Long? =
        response.headers[HttpHeaders.RetryAfter]?.trim()?.toLongOrNull()?.coerceAtLeast(0)

    private inline fun <reified T> encode(value: T): JsonElement = ContractJson.encodeToJsonElement(value)

    private inline fun <reified T> decode(answer: Answer): T =
        try {
            ContractJson.decodeFromString<T>(answer.text)
        } catch (e: Exception) {
            throw ApiError.Decode("Undecodable answer: ${e.message}", answer.traceId, e)
        }

    private fun binary(answer: Answer): BinaryAnswer =
        BinaryAnswer(answer.status, answer.bytes ?: ByteArray(0), answer.contentType)

    private inline fun <reified T> data(answer: Answer): T {
        val envelope = decode<Envelope<JsonElement>>(answer)
        return try {
            ContractJson.decodeFromJsonElement<T>(envelope.data)
        } catch (e: Exception) {
            throw ApiError.Decode("Undecodable data: ${e.message}", answer.traceId, e)
        }
    }

    // ---- built-in apps' tools and any app's settings --------------------------------------

    /**
     * Runs one built-in app tool, [route] being one of the `Routes.appTool…` routes
     * (`POST /api/app-tools/<app>/<tool>`): the web's run-tool path, the person's scopes
     * and approvals. [params] is the tool's params (its `AppTool…RequestParams`, encoded);
     * [idempotencyKey] (a uuid kept until an answer arrives) makes a write sent again after
     * a lost answer answer the first answer instead of running twice.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun runAppTool(
        route: RouteSpec,
        params: JsonElement = JsonObject(emptyMap()),
        threadId: String? = null,
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): AppToolAnswer {
        require(route.method == "POST" && route.path.startsWith(APP_TOOLS_PREFIX)) {
            "runAppTool takes a Routes.appTool… route, not ${route.method} ${route.path}"
        }
        val body = buildMap<String, JsonElement> {
            put("params", params)
            if (threadId != null) put("threadId", JsonPrimitive(threadId))
        }
        val headers = if (idempotencyKey != null) mapOf(IDEMPOTENCY_KEY_HEADER to idempotencyKey) else emptyMap()
        val answer = send(route, body = JsonObject(body), headers = headers, traceId = traceId)
        return AppToolAnswer.of(decode<Envelope<JsonElement>>(answer).data)
    }

    /**
     * The sections of [app]'s settings page the caller sees (user sections, then the org
     * sections whose admin scope they hold), blocks as the manifest declares them.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun getAppSettingsSections(
        app: String,
        traceId: String = TraceId.next(),
    ): GetAppSettingsSectionsData = data(send(Routes.getAppSettingsSections, path = mapOf("app" to app), traceId = traceId))

    /** An app's workspace (`org`) or own (`user`) settings the caller may read. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun getAppSettings(
        app: String,
        scope: AppSettingsScope,
        traceId: String = TraceId.next(),
    ): GetAppSettingsOrgData {
        val route = if (scope == AppSettingsScope.ORG) Routes.getAppSettingsOrg else Routes.getAppSettingsUser
        return data(send(route, path = mapOf("app" to app), traceId = traceId))
    }

    /**
     * Saves app settings: `{ path, value }` for one field, `{ values }` for several fields of
     * one tool-backed section. The answer's `pending` (a 202) means the save waits for approval.
     * [idempotencyKey] (a uuid kept until an answer arrives) makes a save sent again after a
     * lost answer answer the first one: a gated save parks one approval, never two.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun patchAppSettings(
        app: String,
        scope: AppSettingsScope,
        body: JsonElement,
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): JsonElement {
        val route = if (scope == AppSettingsScope.ORG) Routes.patchAppSettingsOrg else Routes.patchAppSettingsUser
        val headers = if (idempotencyKey != null) mapOf(IDEMPOTENCY_KEY_HEADER to idempotencyKey) else emptyMap()
        return data(send(route, path = mapOf("app" to app), body = body, headers = headers, traceId = traceId))
    }

    /** A created entity's id: the whole answer, or an idempotent replay's minimal one. */
    @kotlinx.serialization.Serializable
    class CreatedId(val id: String)

    /** A send's ids: both on the first answer, null on an idempotent replay. */
    @kotlinx.serialization.Serializable
    data class SentMailIds(val conversationId: String? = null, val messageId: String? = null)

    /**
     * Runs [tool], one of the tools [app]'s settings page names (a list, tree, options or
     * status tool, or a field's get/set), as a person's click: the web's run-tool path, the
     * person's scopes and approvals. Any other tool answers 404. [idempotencyKey] (a uuid
     * kept until an answer arrives) makes a write sent again after a lost answer answer the
     * first one; a tool the app declares read-only takes none.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun runAppSettingsTool(
        app: String,
        tool: String,
        body: RunAppSettingsToolRequest = RunAppSettingsToolRequest(),
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): AppToolAnswer {
        val answer = send(
            Routes.runAppSettingsTool,
            path = mapOf("app" to app, "tool" to tool),
            body = encode(body),
            headers = idempotencyHeaders(idempotencyKey),
            traceId = traceId,
        )
        return AppToolAnswer.of(decode<Envelope<JsonElement>>(answer).data)
    }

    // ---- add-ons and the App store (`/api/app-catalog`) -------------------------------------

    /**
     * The apps the caller sees with their manifests and interface bundle URLs (`ui.js`, with
     * its `?t=` token when not first-party): the add-on list. The bundle itself is fetched
     * by URL, never through this client.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun listAddonManifests(
        traceId: String = TraceId.next(),
    ): ListAddonManifestsResponse = decode(send(Routes.listAddonManifests, traceId = traceId))

    /**
     * The panels apps contribute to [slot] of a kernel screen (`ticket:detail:panel`,
     * `contact_detail`...) for this viewer, sorted; [forTool] (an approval card's
     * `<app>:<tool>`) keeps the panels contributed for that tool only. Outside `/api/apps`.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun listSlotPanels(
        slot: String,
        forTool: String? = null,
        traceId: String = TraceId.next(),
    ): List<ListSlotPanelsDataPanelsItem> =
        data<ListSlotPanelsData>(
            send(Routes.listSlotPanels, path = mapOf("slot" to slot), query = query("for_tool" to forTool), traceId = traceId),
        ).panels

    /** The App store listings with their installed state (admins; the Android store only). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun listAppStoreCatalog(
        traceId: String = TraceId.next(),
    ): ListAppStoreCatalogData = data(send(Routes.listAppStoreCatalog, traceId = traceId))

    /** Whether this workspace may install, upgrade and remove apps (admins). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun getAppStoreInstallPermission(
        traceId: String = TraceId.next(),
    ): GetAppStoreInstallPermissionData = data(send(Routes.getAppStoreInstallPermission, traceId = traceId))

    /** Installs the first-party catalogue app [name] in one click. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun installAppStoreApp(
        name: String,
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): Map<String, JsonElement> = data(
        send(Routes.installAppStoreApp, path = mapOf("name" to name), headers = idempotencyHeaders(idempotencyKey), traceId = traceId),
    )

    /** Reads [name]'s update channel: up to date, or the new version and what it adds. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun previewAppStoreUpgrade(
        name: String,
        traceId: String = TraceId.next(),
    ): Map<String, JsonElement> = data(send(Routes.previewAppStoreUpgrade, path = mapOf("name" to name), traceId = traceId))

    /** Upgrades [name] from its update channel with the grants the admin consented to. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun applyAppStoreUpgrade(
        name: String,
        grants: ApplyAppStoreUpgradeRequest,
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): Map<String, JsonElement> = data(
        send(
            Routes.applyAppStoreUpgrade,
            path = mapOf("name" to name),
            body = encode(grants),
            headers = idempotencyHeaders(idempotencyKey),
            traceId = traceId,
        ),
    )

    /** Makes [name]'s previous version the active one again. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun rollbackAppStoreApp(
        name: String,
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): Map<String, JsonElement> = data(
        send(Routes.rollbackAppStoreApp, path = mapOf("name" to name), headers = idempotencyHeaders(idempotencyKey), traceId = traceId),
    )

    /** The hosts [name] may reach: declared, granted and waiting for consent. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun getAppStoreOutbound(
        name: String,
        traceId: String = TraceId.next(),
    ): Map<String, JsonElement> = data(send(Routes.getAppStoreOutbound, path = mapOf("name" to name), traceId = traceId))

    /** Grants hosts waiting for consent, or revokes granted ones, for [name]. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setAppStoreOutbound(
        name: String,
        change: SetAppStoreOutboundRequest,
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): Map<String, JsonElement> = data(
        send(
            Routes.setAppStoreOutbound,
            path = mapOf("name" to name),
            body = encode(change),
            headers = idempotencyHeaders(idempotencyKey),
            traceId = traceId,
        ),
    )

    /** Records or withdraws the admin's approval that [name]'s interface runs with their session. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setAppStoreUiApproval(
        name: String,
        approval: SetAppStoreUiApprovalRequest,
        idempotencyKey: String? = null,
        traceId: String = TraceId.next(),
    ): SetAppStoreUiApprovalData = data(
        send(
            Routes.setAppStoreUiApproval,
            path = mapOf("name" to name),
            body = encode(approval),
            headers = idempotencyHeaders(idempotencyKey),
            traceId = traceId,
        ),
    )

    private fun idempotencyHeaders(key: String?): Map<String, String> =
        if (key != null) mapOf(IDEMPOTENCY_KEY_HEADER to key) else emptyMap()

    private fun query(vararg pairs: Pair<String, Any?>): List<Pair<String, String>> =
        pairs.mapNotNull { (k, v) -> v?.let { k to it.toString() } }

    /** A dashboard's filter values as the routes read them: `f.<filterId>=value`, one pair per value. */
    private fun filterQuery(filters: Map<String, List<String>>): List<Pair<String, String>> =
        filters.entries.sortedBy { it.key }.flatMap { (id, values) -> values.map { "f.$id" to it } }

    // ---- Join, password reset, two-step verification (auth/native-contract.ts) -------------

    /** Whether an invitation is still good; a 404 [ApiError.Http] when it is not. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun validateInvite(token: String, traceId: String = TraceId.next()): ValidateInviteData =
        data(send(Routes.validateInvite, path = mapOf("token" to token), traceId = traceId))

    /** Accept an invitation (`inviteToken` + `name`): the new member's session. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun joinWithInvite(body: JoinWithInviteRequest, traceId: String = TraceId.next()): RefreshSessionData =
        data(send(Routes.joinWithInvite, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun requestPasswordReset(body: RequestPasswordResetRequest, traceId: String = TraceId.next()): LogoutData =
        data(send(Routes.requestPasswordReset, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun confirmPasswordReset(body: ConfirmPasswordResetRequest, traceId: String = TraceId.next()): LogoutData =
        data(send(Routes.confirmPasswordReset, body = encode(body), traceId = traceId))

    /** [reset] starts over (`?reset=true`), dropping a setup still pending. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setupTotp(body: SetupTotpRequest, reset: Boolean = false, traceId: String = TraceId.next()): SetupTotpData =
        data(send(Routes.setupTotp, query = if (reset) listOf("reset" to "true") else emptyList(), body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun confirmTotp(body: ConfirmTotpRequest, traceId: String = TraceId.next()): LogoutData =
        data(send(Routes.confirmTotp, body = encode(body), traceId = traceId))

    // ---- Settings > Notifications (notifications/native-contract.ts) ----------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getNotificationSettings(traceId: String = TraceId.next()): GetNotificationSettingsData =
        data(send(Routes.getNotificationSettings, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateNotificationSettings(body: UpdateNotificationSettingsRequest, traceId: String = TraceId.next()): GetNotificationSettingsData =
        data(send(Routes.updateNotificationSettings, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getNotificationConversations(traceId: String = TraceId.next()): GetNotificationConversationsData =
        data(send(Routes.getNotificationConversations, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getOnCall(traceId: String = TraceId.next()): GetOnCallData =
        data(send(Routes.getOnCall, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setOnCall(body: SetOnCallRequest, traceId: String = TraceId.next()): GetOnCallData =
        data(send(Routes.setOnCall, body = encode(body), traceId = traceId))

    // ---- Sidebar, connection settings, discussions, Google client ----------------------------

    /** Replace the apps hidden from one's own Work list (Settings > Sidebar). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setOwnHiddenApps(body: SetOwnHiddenAppsRequest, traceId: String = TraceId.next()): SetOwnHiddenAppsData =
        data(send(Routes.setOwnHiddenApps, body = encode(body), traceId = traceId))

    /** A connected account's stored non-secret settings, to prefill its edit form. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun getConnectionSettings(id: String, traceId: String = TraceId.next()): GetConnectionSettingsData =
        data(send(Routes.getConnectionSettings, path = mapOf("id" to id), traceId = traceId))

    /** A record's discussion thread, created on first open (404 `not_found`, 422 `discussion_not_declared`). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun openEntityDiscussion(body: OpenEntityDiscussionRequest, traceId: String = TraceId.next()): OpenCompanyDiscussionData =
        data(send(Routes.openEntityDiscussion, body = encode(body), traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun getGoogleIntegration(traceId: String = TraceId.next()): RemoveGoogleIntegrationData =
        data(send(Routes.getGoogleIntegration, traceId = traceId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun removeGoogleIntegration(traceId: String = TraceId.next()): RemoveGoogleIntegrationData =
        data(send(Routes.removeGoogleIntegration, traceId = traceId))

    companion object {
        const val NATIVE_HEADER: String = "X-Liaison-Native"
        const val CLIENT_HEADER: String = "X-Liaison-Client"
        const val REQUEST_ID_HEADER: String = "X-Request-Id"
        /** A write's idempotency key (a uuid): the same key answers the first answer. */
        const val IDEMPOTENCY_KEY_HEADER: String = "Idempotency-Key"
        private const val APP_TOOLS_PREFIX: String = "/api/app-tools/"
        /** The 403 `error.code` of a suspended or closed workspace (shared ORG_SUSPENDED_CODE). */
        const val ORG_SUSPENDED_CODE: String = "org_suspended"
        private const val HttpTimeoutInfinite: Long = Long.MAX_VALUE
    }
}

/** The modes `GET /api/approvals` answers (one per call). */
data class ApprovalsQuery(
    val status: String? = null,
    val decidableByMe: Boolean? = null,
    val requestedByMe: Boolean? = null,
    val app: String? = null,
    val bundleId: String? = null,
    val threadId: String? = null,
    val ticketId: String? = null,
    val conversationId: String? = null,
) {
    internal fun toQuery(): List<Pair<String, String>> =
        listOfNotNull(
            status?.let { "status" to it },
            decidableByMe?.let { "decidableByMe" to it.toString() },
            requestedByMe?.let { "requestedByMe" to it.toString() },
            app?.let { "app" to it },
            bundleId?.let { "bundleId" to it },
            threadId?.let { "threadId" to it },
            ticketId?.let { "ticketId" to it },
            conversationId?.let { "conversationId" to it },
        )

    companion object {
        /** Pending approvals the caller can decide. */
        fun decidableByMe(app: String? = null): ApprovalsQuery = ApprovalsQuery(status = "pending", decidableByMe = true, app = app)

        /** Pending approvals the caller asked for. */
        fun requestedByMe(): ApprovalsQuery = ApprovalsQuery(status = "pending", requestedByMe = true)
    }
}

/** Parses `text/event-stream` lines into events (blank line dispatches; `:` comments skipped). */
internal class SseParser {
    private var event = "message"
    private val data = StringBuilder()
    private var hasData = false

    fun line(line: String): SseEvent? {
        if (line.isEmpty()) return dispatch()
        if (line.startsWith(":")) return null
        val colon = line.indexOf(':')
        val field = if (colon < 0) line else line.substring(0, colon)
        val value = if (colon < 0) "" else line.substring(colon + 1).removePrefix(" ")
        when (field) {
            "event" -> event = value
            "data" -> {
                if (hasData) data.append('\n')
                data.append(value)
                hasData = true
            }
        }
        return null
    }

    fun end(): SseEvent? = dispatch()

    private fun dispatch(): SseEvent? {
        val out = if (hasData) SseEvent(event, data.toString()) else null
        event = "message"
        data.clear()
        hasData = false
        return out
    }
}

/**
 * The bytes of a route that answers a file or an image (`/api/files/{id}/inline`,
 * `/api/mail/image-proxy`): [status] is 206 for a Range request, [contentType] the
 * served media type.
 */
class BinaryAnswer(val status: Int, val bytes: ByteArray, val contentType: String?)

/**
 * A checklist write's answer. A replay (the same Idempotency-Key after a lost answer) carries
 * no items, only `{}`: the write already ran, and the caller re-reads the checklist.
 */
@kotlinx.serialization.Serializable
private data class ChecklistWriteAnswer(val items: List<GetTaskChecklistDataItemsItem> = emptyList())

/** A multipart/form-data request body: text [fields], then one file part named [fileField]. */
internal class FormBody(
    val fields: List<Pair<String, String>>,
    val fileField: String,
    val file: ByteArray,
    val fileType: String,
)
