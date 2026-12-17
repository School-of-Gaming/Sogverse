export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  public: {
    Tables: {
      account_consent_acceptances: {
        Row: {
          accepted_at: string
          customer_id: string
          document_slug: string
          document_version: string
        }
        Insert: {
          accepted_at?: string
          customer_id: string
          document_slug: string
          document_version: string
        }
        Update: {
          accepted_at?: string
          customer_id?: string
          document_slug?: string
          document_version?: string
        }
        Relationships: [
          {
            foreignKeyName: "account_consent_acceptances_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "account_consent_acceptances_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "account_consent_acceptances_document_fkey"
            columns: ["document_slug", "document_version"]
            isOneToOne: false
            referencedRelation: "consent_document_versions"
            referencedColumns: ["document_slug", "version"]
          },
        ]
      }
      bookings: {
        Row: {
          ad_purchase_reported_at: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          checkout_closes_at: string | null
          created_at: string
          currency: string | null
          customer_id: string
          id: string
          participant_id: string
          product_id: string
          purchase_shape: string | null
          school_of_gaming_marketing_opt_in: boolean | null
          session_date: string | null
          settled_at: string | null
          status: Database["public"]["Enums"]["booking_status"]
          stripe_checkout_session_id: string | null
          utm_campaign: string | null
          utm_content: string | null
          utm_medium: string | null
          utm_source: string | null
          utm_term: string | null
        }
        Insert: {
          ad_purchase_reported_at?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          checkout_closes_at?: string | null
          created_at?: string
          currency?: string | null
          customer_id: string
          id?: string
          participant_id: string
          product_id: string
          purchase_shape?: string | null
          school_of_gaming_marketing_opt_in?: boolean | null
          session_date?: string | null
          settled_at?: string | null
          status?: Database["public"]["Enums"]["booking_status"]
          stripe_checkout_session_id?: string | null
          utm_campaign?: string | null
          utm_content?: string | null
          utm_medium?: string | null
          utm_source?: string | null
          utm_term?: string | null
        }
        Update: {
          ad_purchase_reported_at?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          checkout_closes_at?: string | null
          created_at?: string
          currency?: string | null
          customer_id?: string
          id?: string
          participant_id?: string
          product_id?: string
          purchase_shape?: string | null
          school_of_gaming_marketing_opt_in?: boolean | null
          session_date?: string | null
          settled_at?: string | null
          status?: Database["public"]["Enums"]["booking_status"]
          stripe_checkout_session_id?: string | null
          utm_campaign?: string | null
          utm_content?: string | null
          utm_medium?: string | null
          utm_source?: string | null
          utm_term?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "bookings_cancelled_by_fkey"
            columns: ["cancelled_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bookings_cancelled_by_fkey"
            columns: ["cancelled_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bookings_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bookings_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bookings_participant_id_fkey"
            columns: ["participant_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bookings_participant_id_fkey"
            columns: ["participant_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bookings_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      catalogue_images: {
        Row: {
          created_at: string
          id: string
          label: string
          path: string
          purpose: Database["public"]["Enums"]["catalogue_image_purpose"]
          sha256: string
        }
        Insert: {
          created_at?: string
          id?: string
          label: string
          path: string
          purpose: Database["public"]["Enums"]["catalogue_image_purpose"]
          sha256: string
        }
        Update: {
          created_at?: string
          id?: string
          label?: string
          path?: string
          purpose?: Database["public"]["Enums"]["catalogue_image_purpose"]
          sha256?: string
        }
        Relationships: []
      }
      chat_channel_locks: {
        Row: {
          channel_id: string
          locked_at: string | null
          locked_by: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          channel_id: string
          locked_at?: string | null
          locked_by?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          channel_id?: string
          locked_at?: string | null
          locked_by?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "chat_channel_locks_channel_id_fkey"
            columns: ["channel_id"]
            isOneToOne: false
            referencedRelation: "chat_channels"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chat_channel_locks_locked_by_fkey"
            columns: ["locked_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chat_channel_locks_locked_by_fkey"
            columns: ["locked_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chat_channel_locks_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chat_channel_locks_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      chat_channels: {
        Row: {
          created_at: string
          group_id: string
          id: string
          session_ends_at: string
          session_opens_at: string
          type: Database["public"]["Enums"]["chat_channel_type"]
        }
        Insert: {
          created_at?: string
          group_id: string
          id?: string
          session_ends_at: string
          session_opens_at: string
          type: Database["public"]["Enums"]["chat_channel_type"]
        }
        Update: {
          created_at?: string
          group_id?: string
          id?: string
          session_ends_at?: string
          session_opens_at?: string
          type?: Database["public"]["Enums"]["chat_channel_type"]
        }
        Relationships: [
          {
            foreignKeyName: "chat_channels_group_id_fkey"
            columns: ["group_id"]
            isOneToOne: false
            referencedRelation: "product_groups"
            referencedColumns: ["id"]
          },
        ]
      }
      chat_messages: {
        Row: {
          body: string | null
          channel_id: string
          created_at: string
          edited_at: string | null
          hidden_at: string | null
          hidden_by: string | null
          id: string
          image_height: number | null
          image_stored_at: string | null
          image_width: number | null
          reply_to_message_id: string | null
          sender_id: string
        }
        Insert: {
          body?: string | null
          channel_id: string
          created_at?: string
          edited_at?: string | null
          hidden_at?: string | null
          hidden_by?: string | null
          id: string
          image_height?: number | null
          image_stored_at?: string | null
          image_width?: number | null
          reply_to_message_id?: string | null
          sender_id: string
        }
        Update: {
          body?: string | null
          channel_id?: string
          created_at?: string
          edited_at?: string | null
          hidden_at?: string | null
          hidden_by?: string | null
          id?: string
          image_height?: number | null
          image_stored_at?: string | null
          image_width?: number | null
          reply_to_message_id?: string | null
          sender_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "chat_messages_channel_id_fkey"
            columns: ["channel_id"]
            isOneToOne: false
            referencedRelation: "chat_channels"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chat_messages_hidden_by_fkey"
            columns: ["hidden_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chat_messages_hidden_by_fkey"
            columns: ["hidden_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chat_messages_reply_to_message_id_fkey"
            columns: ["reply_to_message_id"]
            isOneToOne: false
            referencedRelation: "chat_messages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chat_messages_sender_id_fkey"
            columns: ["sender_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chat_messages_sender_id_fkey"
            columns: ["sender_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      chat_reactions: {
        Row: {
          channel_id: string
          code: string
          created_at: string
          message_id: string
          sender_id: string
        }
        Insert: {
          channel_id: string
          code: string
          created_at?: string
          message_id: string
          sender_id: string
        }
        Update: {
          channel_id?: string
          code?: string
          created_at?: string
          message_id?: string
          sender_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "chat_reactions_channel_id_fkey"
            columns: ["channel_id"]
            isOneToOne: false
            referencedRelation: "chat_channels"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chat_reactions_message_id_fkey"
            columns: ["message_id"]
            isOneToOne: false
            referencedRelation: "chat_messages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chat_reactions_sender_id_fkey"
            columns: ["sender_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chat_reactions_sender_id_fkey"
            columns: ["sender_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      consent_acceptances: {
        Row: {
          accepted_at: string
          accepted_by: string
          customer_id: string
          document_slug: string
          document_version: string
          id: string
          participant_id: string
          product_id: string
        }
        Insert: {
          accepted_at?: string
          accepted_by: string
          customer_id: string
          document_slug: string
          document_version: string
          id?: string
          participant_id: string
          product_id: string
        }
        Update: {
          accepted_at?: string
          accepted_by?: string
          customer_id?: string
          document_slug?: string
          document_version?: string
          id?: string
          participant_id?: string
          product_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "consent_acceptances_accepted_by_fkey"
            columns: ["accepted_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "consent_acceptances_accepted_by_fkey"
            columns: ["accepted_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "consent_acceptances_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "consent_acceptances_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "consent_acceptances_document_fkey"
            columns: ["document_slug", "document_version"]
            isOneToOne: false
            referencedRelation: "consent_document_versions"
            referencedColumns: ["document_slug", "version"]
          },
          {
            foreignKeyName: "consent_acceptances_participant_id_fkey"
            columns: ["participant_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "consent_acceptances_participant_id_fkey"
            columns: ["participant_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "consent_acceptances_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      consent_answer_counts: {
        Row: {
          answer: Database["public"]["Enums"]["consent_answer"]
          count: number
          day: string
          page: string | null
        }
        Insert: {
          answer: Database["public"]["Enums"]["consent_answer"]
          count: number
          day: string
          page?: string | null
        }
        Update: {
          answer?: Database["public"]["Enums"]["consent_answer"]
          count?: number
          day?: string
          page?: string | null
        }
        Relationships: []
      }
      consent_document_versions: {
        Row: {
          created_at: string
          document_slug: string
          version: string
        }
        Insert: {
          created_at?: string
          document_slug: string
          version: string
        }
        Update: {
          created_at?: string
          document_slug?: string
          version?: string
        }
        Relationships: [
          {
            foreignKeyName: "consent_document_versions_document_slug_fkey"
            columns: ["document_slug"]
            isOneToOne: false
            referencedRelation: "consent_documents"
            referencedColumns: ["slug"]
          },
        ]
      }
      consent_documents: {
        Row: {
          created_at: string
          slug: string
        }
        Insert: {
          created_at?: string
          slug: string
        }
        Update: {
          created_at?: string
          slug?: string
        }
        Relationships: []
      }
      customer_profiles: {
        Row: {
          pin_hash: string | null
          stripe_customer_id: string | null
          user_id: string
        }
        Insert: {
          pin_hash?: string | null
          stripe_customer_id?: string | null
          user_id: string
        }
        Update: {
          pin_hash?: string | null
          stripe_customer_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_profiles_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_profiles_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      discord_link_tokens: {
        Row: {
          created_at: string
          discord_user_id: string
          discord_username: string
          expires_at: string
          token_hash: string
        }
        Insert: {
          created_at?: string
          discord_user_id: string
          discord_username: string
          expires_at?: string
          token_hash: string
        }
        Update: {
          created_at?: string
          discord_user_id?: string
          discord_username?: string
          expires_at?: string
          token_hash?: string
        }
        Relationships: []
      }
      discord_links: {
        Row: {
          discord_user_id: string
          discord_username: string
          linked_at: string
          profile_id: string
        }
        Insert: {
          discord_user_id: string
          discord_username: string
          linked_at?: string
          profile_id: string
        }
        Update: {
          discord_user_id?: string
          discord_username?: string
          linked_at?: string
          profile_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "discord_links_profile_id_fkey"
            columns: ["profile_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "discord_links_profile_id_fkey"
            columns: ["profile_id"]
            isOneToOne: true
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      enrollments: {
        Row: {
          created_at: string
          id: string
          participant_id: string
          product_id: string
          was_seated_at_a_session: boolean | null
        }
        Insert: {
          created_at?: string
          id?: string
          participant_id: string
          product_id: string
        }
        Update: {
          created_at?: string
          id?: string
          participant_id?: string
          product_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "enrollments_participant_id_fkey"
            columns: ["participant_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "enrollments_participant_id_fkey"
            columns: ["participant_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "enrollments_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      family_subscriptions: {
        Row: {
          cancel_at: string | null
          created_at: string
          currency: string
          current_period_end: string | null
          customer_id: string
          ended_at: string | null
          id: string
          seat_id: string
          status: string
          stripe_customer_id: string
          stripe_price_id: string | null
          stripe_subscription_id: string
          updated_at: string
        }
        Insert: {
          cancel_at?: string | null
          created_at?: string
          currency: string
          current_period_end?: string | null
          customer_id: string
          ended_at?: string | null
          id?: string
          seat_id: string
          status: string
          stripe_customer_id: string
          stripe_price_id?: string | null
          stripe_subscription_id: string
          updated_at?: string
        }
        Update: {
          cancel_at?: string | null
          created_at?: string
          currency?: string
          current_period_end?: string | null
          customer_id?: string
          ended_at?: string | null
          id?: string
          seat_id?: string
          status?: string
          stripe_customer_id?: string
          stripe_price_id?: string | null
          stripe_subscription_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "family_subscriptions_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "family_subscriptions_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "family_subscriptions_seat_id_fkey"
            columns: ["seat_id"]
            isOneToOne: true
            referencedRelation: "seats"
            referencedColumns: ["id"]
          },
        ]
      }
      gamer_consent_acceptances: {
        Row: {
          accepted_at: string
          accepted_by: string
          document_slug: string
          document_version: string
          gamer_id: string
        }
        Insert: {
          accepted_at?: string
          accepted_by: string
          document_slug: string
          document_version: string
          gamer_id: string
        }
        Update: {
          accepted_at?: string
          accepted_by?: string
          document_slug?: string
          document_version?: string
          gamer_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "gamer_consent_acceptances_accepted_by_fkey"
            columns: ["accepted_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gamer_consent_acceptances_accepted_by_fkey"
            columns: ["accepted_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gamer_consent_acceptances_document_fkey"
            columns: ["document_slug", "document_version"]
            isOneToOne: false
            referencedRelation: "consent_document_versions"
            referencedColumns: ["document_slug", "version"]
          },
          {
            foreignKeyName: "gamer_consent_acceptances_gamer_id_fkey"
            columns: ["gamer_id"]
            isOneToOne: false
            referencedRelation: "gamer_profiles"
            referencedColumns: ["user_id"]
          },
        ]
      }
      gamer_group_creations: {
        Row: {
          created_at: string
          creations: Json
          group_id: string
          participant_id: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          created_at?: string
          creations: Json
          group_id: string
          participant_id: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          created_at?: string
          creations?: Json
          group_id?: string
          participant_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "gamer_group_creations_group_id_fkey"
            columns: ["group_id"]
            isOneToOne: false
            referencedRelation: "product_groups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gamer_group_creations_participant_id_fkey"
            columns: ["participant_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gamer_group_creations_participant_id_fkey"
            columns: ["participant_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gamer_group_creations_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gamer_group_creations_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      gamer_group_notes: {
        Row: {
          created_at: string
          group_id: string
          note: string
          participant_id: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          created_at?: string
          group_id: string
          note: string
          participant_id: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          created_at?: string
          group_id?: string
          note?: string
          participant_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "gamer_group_notes_group_id_fkey"
            columns: ["group_id"]
            isOneToOne: false
            referencedRelation: "product_groups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gamer_group_notes_participant_id_fkey"
            columns: ["participant_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gamer_group_notes_participant_id_fkey"
            columns: ["participant_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gamer_group_notes_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gamer_group_notes_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      gamer_photo_consent_events: {
        Row: {
          answered_by: string | null
          consent_type: Database["public"]["Enums"]["gamer_photo_consent_type"]
          created_at: string
          gamer_id: string
          granted: boolean
          id: string
          source: string
        }
        Insert: {
          answered_by?: string | null
          consent_type: Database["public"]["Enums"]["gamer_photo_consent_type"]
          created_at?: string
          gamer_id: string
          granted: boolean
          id?: string
          source: string
        }
        Update: {
          answered_by?: string | null
          consent_type?: Database["public"]["Enums"]["gamer_photo_consent_type"]
          created_at?: string
          gamer_id?: string
          granted?: boolean
          id?: string
          source?: string
        }
        Relationships: [
          {
            foreignKeyName: "gamer_photo_consent_events_answered_by_fkey"
            columns: ["answered_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gamer_photo_consent_events_answered_by_fkey"
            columns: ["answered_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gamer_photo_consent_events_gamer_id_fkey"
            columns: ["gamer_id"]
            isOneToOne: false
            referencedRelation: "gamer_profiles"
            referencedColumns: ["user_id"]
          },
        ]
      }
      gamer_photo_consents: {
        Row: {
          consent_type: Database["public"]["Enums"]["gamer_photo_consent_type"]
          gamer_id: string
          granted: boolean
          updated_at: string
        }
        Insert: {
          consent_type: Database["public"]["Enums"]["gamer_photo_consent_type"]
          gamer_id: string
          granted: boolean
          updated_at?: string
        }
        Update: {
          consent_type?: Database["public"]["Enums"]["gamer_photo_consent_type"]
          gamer_id?: string
          granted?: boolean
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "gamer_photo_consents_gamer_id_fkey"
            columns: ["gamer_id"]
            isOneToOne: false
            referencedRelation: "gamer_profiles"
            referencedColumns: ["user_id"]
          },
        ]
      }
      gamer_profiles: {
        Row: {
          birth_month: number
          birth_year: number
          gender: Database["public"]["Enums"]["gender_type"] | null
          sign_in: Database["public"]["Enums"]["gamer_sign_in"]
          user_id: string
        }
        Insert: {
          birth_month: number
          birth_year: number
          gender?: Database["public"]["Enums"]["gender_type"] | null
          sign_in?: Database["public"]["Enums"]["gamer_sign_in"]
          user_id: string
        }
        Update: {
          birth_month?: number
          birth_year?: number
          gender?: Database["public"]["Enums"]["gender_type"] | null
          sign_in?: Database["public"]["Enums"]["gamer_sign_in"]
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "gamer_profiles_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gamer_profiles_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      gedu_contract_acceptances: {
        Row: {
          accepted_at: string
          contract_version: string
          gedu_id: string
          signed_name: string
        }
        Insert: {
          accepted_at?: string
          contract_version: string
          gedu_id: string
          signed_name: string
        }
        Update: {
          accepted_at?: string
          contract_version?: string
          gedu_id?: string
          signed_name?: string
        }
        Relationships: [
          {
            foreignKeyName: "gedu_contract_acceptances_contract_version_fkey"
            columns: ["contract_version"]
            isOneToOne: false
            referencedRelation: "gedu_contract_versions"
            referencedColumns: ["version"]
          },
          {
            foreignKeyName: "gedu_contract_acceptances_gedu_id_fkey"
            columns: ["gedu_id"]
            isOneToOne: false
            referencedRelation: "gedu_profiles"
            referencedColumns: ["user_id"]
          },
        ]
      }
      gedu_contract_versions: {
        Row: {
          created_at: string
          version: string
        }
        Insert: {
          created_at?: string
          version: string
        }
        Update: {
          created_at?: string
          version?: string
        }
        Relationships: []
      }
      gedu_group_assignments: {
        Row: {
          created_at: string
          end_cause: Database["public"]["Enums"]["assignment_end_cause"] | null
          ended_at: string | null
          ended_by: string | null
          gedu_id: string
          group_id: string
          id: string
          product_id: string
          role: Database["public"]["Enums"]["gedu_assignment_role"]
          start_cause: Database["public"]["Enums"]["assignment_start_cause"]
          started_at: string
          started_by: string | null
        }
        Insert: {
          created_at?: string
          end_cause?: Database["public"]["Enums"]["assignment_end_cause"] | null
          ended_at?: string | null
          ended_by?: string | null
          gedu_id: string
          group_id: string
          id?: string
          product_id: string
          role?: Database["public"]["Enums"]["gedu_assignment_role"]
          start_cause: Database["public"]["Enums"]["assignment_start_cause"]
          started_at: string
          started_by?: string | null
        }
        Update: {
          created_at?: string
          end_cause?: Database["public"]["Enums"]["assignment_end_cause"] | null
          ended_at?: string | null
          ended_by?: string | null
          gedu_id?: string
          group_id?: string
          id?: string
          product_id?: string
          role?: Database["public"]["Enums"]["gedu_assignment_role"]
          start_cause?: Database["public"]["Enums"]["assignment_start_cause"]
          started_at?: string
          started_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "gedu_group_assignments_ended_by_fkey"
            columns: ["ended_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gedu_group_assignments_ended_by_fkey"
            columns: ["ended_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gedu_group_assignments_gedu_id_fkey"
            columns: ["gedu_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gedu_group_assignments_gedu_id_fkey"
            columns: ["gedu_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gedu_group_assignments_group_id_fkey"
            columns: ["group_id"]
            isOneToOne: false
            referencedRelation: "product_groups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gedu_group_assignments_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gedu_group_assignments_started_by_fkey"
            columns: ["started_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gedu_group_assignments_started_by_fkey"
            columns: ["started_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      gedu_group_trainees: {
        Row: {
          created_at: string
          gedu_id: string
          group_id: string
          product_id: string
        }
        Insert: {
          created_at?: string
          gedu_id: string
          group_id: string
          product_id: string
        }
        Update: {
          created_at?: string
          gedu_id?: string
          group_id?: string
          product_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "gedu_group_trainees_gedu_id_fkey"
            columns: ["gedu_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gedu_group_trainees_gedu_id_fkey"
            columns: ["gedu_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gedu_group_trainees_group_id_fkey"
            columns: ["group_id"]
            isOneToOne: false
            referencedRelation: "product_groups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gedu_group_trainees_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      gedu_locations: {
        Row: {
          created_at: string
          gedu_id: string
          location_id: string
        }
        Insert: {
          created_at?: string
          gedu_id: string
          location_id: string
        }
        Update: {
          created_at?: string
          gedu_id?: string
          location_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "gedu_locations_gedu_id_fkey"
            columns: ["gedu_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gedu_locations_gedu_id_fkey"
            columns: ["gedu_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gedu_locations_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
        ]
      }
      gedu_profiles: {
        Row: {
          certified: boolean
          certified_at: string | null
          certified_by: string | null
          criminal_record_check_at: string | null
          criminal_record_check_by: string | null
          criminal_record_check_passed: boolean
          user_id: string
        }
        Insert: {
          certified?: boolean
          certified_at?: string | null
          certified_by?: string | null
          criminal_record_check_at?: string | null
          criminal_record_check_by?: string | null
          criminal_record_check_passed?: boolean
          user_id: string
        }
        Update: {
          certified?: boolean
          certified_at?: string | null
          certified_by?: string | null
          criminal_record_check_at?: string | null
          criminal_record_check_by?: string | null
          criminal_record_check_passed?: boolean
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "gedu_profiles_certified_by_fkey"
            columns: ["certified_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gedu_profiles_certified_by_fkey"
            columns: ["certified_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gedu_profiles_criminal_record_check_by_fkey"
            columns: ["criminal_record_check_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gedu_profiles_criminal_record_check_by_fkey"
            columns: ["criminal_record_check_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gedu_profiles_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gedu_profiles_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      gedu_qualifications: {
        Row: {
          gedu_id: string
          granted_at: string
          granted_by: string | null
          qualification: Database["public"]["Enums"]["gedu_qualification"]
        }
        Insert: {
          gedu_id: string
          granted_at?: string
          granted_by?: string | null
          qualification: Database["public"]["Enums"]["gedu_qualification"]
        }
        Update: {
          gedu_id?: string
          granted_at?: string
          granted_by?: string | null
          qualification?: Database["public"]["Enums"]["gedu_qualification"]
        }
        Relationships: [
          {
            foreignKeyName: "gedu_qualifications_gedu_id_fkey"
            columns: ["gedu_id"]
            isOneToOne: false
            referencedRelation: "gedu_profiles"
            referencedColumns: ["user_id"]
          },
          {
            foreignKeyName: "gedu_qualifications_granted_by_fkey"
            columns: ["granted_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "gedu_qualifications_granted_by_fkey"
            columns: ["granted_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      group_session_images: {
        Row: {
          created_at: string
          created_by: string | null
          height: number
          id: string
          session_id: string
          width: number
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          height: number
          id?: string
          session_id: string
          width: number
        }
        Update: {
          created_at?: string
          created_by?: string | null
          height?: number
          id?: string
          session_id?: string
          width?: number
        }
        Relationships: [
          {
            foreignKeyName: "group_session_images_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "group_session_images_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "group_session_images_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "group_sessions"
            referencedColumns: ["id"]
          },
        ]
      }
      group_sessions: {
        Row: {
          created_at: string
          created_by: string | null
          ends_at: string
          gedu_note: string | null
          group_id: string
          id: string
          report: string | null
          report_emailed_at: string | null
          report_emailed_by: string | null
          session_date: string
          starts_at: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          ends_at: string
          gedu_note?: string | null
          group_id: string
          id?: string
          report?: string | null
          report_emailed_at?: string | null
          report_emailed_by?: string | null
          session_date: string
          starts_at: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          ends_at?: string
          gedu_note?: string | null
          group_id?: string
          id?: string
          report?: string | null
          report_emailed_at?: string | null
          report_emailed_by?: string | null
          session_date?: string
          starts_at?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "group_sessions_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "group_sessions_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "group_sessions_group_id_fkey"
            columns: ["group_id"]
            isOneToOne: false
            referencedRelation: "product_groups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "group_sessions_report_emailed_by_fkey"
            columns: ["report_emailed_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "group_sessions_report_emailed_by_fkey"
            columns: ["report_emailed_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "group_sessions_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "group_sessions_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      guide_files: {
        Row: {
          byte_size: number
          file_name: string
          guide_id: string
          locale: string
          storage_path: string
          uploaded_at: string
          uploaded_by: string | null
          uploaded_via: string | null
        }
        Insert: {
          byte_size: number
          file_name: string
          guide_id: string
          locale: string
          storage_path: string
          uploaded_at?: string
          uploaded_by?: string | null
          uploaded_via?: string | null
        }
        Update: {
          byte_size?: number
          file_name?: string
          guide_id?: string
          locale?: string
          storage_path?: string
          uploaded_at?: string
          uploaded_by?: string | null
          uploaded_via?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "guide_files_guide_id_fkey"
            columns: ["guide_id"]
            isOneToOne: false
            referencedRelation: "guides"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "guide_files_uploaded_by_fkey"
            columns: ["uploaded_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "guide_files_uploaded_by_fkey"
            columns: ["uploaded_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      guides: {
        Row: {
          created_at: string
          created_by: string | null
          created_via: string | null
          id: string
          label: string
          last_saved_by: string | null
          last_saved_via: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          created_via?: string | null
          id?: string
          label: string
          last_saved_by?: string | null
          last_saved_via?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          created_via?: string | null
          id?: string
          label?: string
          last_saved_by?: string | null
          last_saved_via?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "guides_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "guides_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "guides_last_saved_by_fkey"
            columns: ["last_saved_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "guides_last_saved_by_fkey"
            columns: ["last_saved_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      help_requests: {
        Row: {
          created_at: string
          id: string
          message: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          message: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          message?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "help_requests_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "help_requests_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      holiday_break_translations: {
        Row: {
          break_id: string
          created_at: string
          locale: string
          name: string
          updated_at: string
        }
        Insert: {
          break_id: string
          created_at?: string
          locale: string
          name: string
          updated_at?: string
        }
        Update: {
          break_id?: string
          created_at?: string
          locale?: string
          name?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "holiday_break_translations_break_id_fkey"
            columns: ["break_id"]
            isOneToOne: false
            referencedRelation: "holiday_breaks"
            referencedColumns: ["id"]
          },
        ]
      }
      holiday_breaks: {
        Row: {
          calendar_id: string
          created_at: string
          end_date: string
          id: string
          start_date: string
          updated_at: string
        }
        Insert: {
          calendar_id: string
          created_at?: string
          end_date: string
          id?: string
          start_date: string
          updated_at?: string
        }
        Update: {
          calendar_id?: string
          created_at?: string
          end_date?: string
          id?: string
          start_date?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "holiday_breaks_calendar_id_fkey"
            columns: ["calendar_id"]
            isOneToOne: false
            referencedRelation: "holiday_calendars"
            referencedColumns: ["id"]
          },
        ]
      }
      holiday_calendars: {
        Row: {
          created_at: string
          id: string
          name: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          name: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          updated_at?: string
        }
        Relationships: []
      }
      invoice_customers: {
        Row: {
          billing_cadence: Database["public"]["Enums"]["invoice_billing_cadence"]
          city: string
          country_code: string
          created_at: string
          fennoa_customer_no: string
          id: string
          invoice_name: string
          invoice_text: string | null
          postal_code: string
          street: string
          updated_at: string
          your_reference: string | null
        }
        Insert: {
          billing_cadence?: Database["public"]["Enums"]["invoice_billing_cadence"]
          city: string
          country_code?: string
          created_at?: string
          fennoa_customer_no: string
          id?: string
          invoice_name: string
          invoice_text?: string | null
          postal_code: string
          street: string
          updated_at?: string
          your_reference?: string | null
        }
        Update: {
          billing_cadence?: Database["public"]["Enums"]["invoice_billing_cadence"]
          city?: string
          country_code?: string
          created_at?: string
          fennoa_customer_no?: string
          id?: string
          invoice_name?: string
          invoice_text?: string | null
          postal_code?: string
          street?: string
          updated_at?: string
          your_reference?: string | null
        }
        Relationships: []
      }
      klaviyo_event_outbox: {
        Row: {
          attempts: number
          customer_id: string
          enqueued_at: string
          facts: Json
          id: string
          kind: Database["public"]["Enums"]["klaviyo_event_kind"]
          last_error: string | null
          leased_until: string | null
          next_attempt_at: string
          occurred_at: string
          product_id: string | null
          source_id: string
          unique_id: string
        }
        Insert: {
          attempts?: number
          customer_id: string
          enqueued_at?: string
          facts?: Json
          id?: string
          kind: Database["public"]["Enums"]["klaviyo_event_kind"]
          last_error?: string | null
          leased_until?: string | null
          next_attempt_at?: string
          occurred_at: string
          product_id?: string | null
          source_id: string
          unique_id: string
        }
        Update: {
          attempts?: number
          customer_id?: string
          enqueued_at?: string
          facts?: Json
          id?: string
          kind?: Database["public"]["Enums"]["klaviyo_event_kind"]
          last_error?: string | null
          leased_until?: string | null
          next_attempt_at?: string
          occurred_at?: string
          product_id?: string | null
          source_id?: string
          unique_id?: string
        }
        Relationships: []
      }
      klaviyo_profile_links: {
        Row: {
          created_at: string
          customer_id: string
          klaviyo_profile_id: string
        }
        Insert: {
          created_at?: string
          customer_id: string
          klaviyo_profile_id: string
        }
        Update: {
          created_at?: string
          customer_id?: string
          klaviyo_profile_id?: string
        }
        Relationships: []
      }
      klaviyo_profile_outbox: {
        Row: {
          attempts: number
          consent_carry_owed: boolean
          customer_id: string
          last_error: string | null
          leased_until: string | null
          next_attempt_at: string
          seq: number
        }
        Insert: {
          attempts?: number
          consent_carry_owed?: boolean
          customer_id: string
          last_error?: string | null
          leased_until?: string | null
          next_attempt_at?: string
          seq?: number
        }
        Update: {
          attempts?: number
          consent_carry_owed?: boolean
          customer_id?: string
          last_error?: string | null
          leased_until?: string | null
          next_attempt_at?: string
          seq?: number
        }
        Relationships: []
      }
      klaviyo_seat_records: {
        Row: {
          customer_id: string
          deleted_at: string | null
          document_hash: string
          participant_id: string
          seat_id: string
          sent_at: string
        }
        Insert: {
          customer_id: string
          deleted_at?: string | null
          document_hash: string
          participant_id: string
          seat_id: string
          sent_at: string
        }
        Update: {
          customer_id?: string
          deleted_at?: string | null
          document_hash?: string
          participant_id?: string
          seat_id?: string
          sent_at?: string
        }
        Relationships: []
      }
      landing_page_publication_translations: {
        Row: {
          locale: string
          page_id: string
          section_texts: Json
          share_image_alt: string
          share_image_id: string | null
          share_title: string
          slug: string
          summary: string
          texts_md5: string | null
          title: string
        }
        Insert: {
          locale: string
          page_id: string
          section_texts: Json
          share_image_alt?: string
          share_image_id?: string | null
          share_title?: string
          slug: string
          summary: string
          texts_md5?: string | null
          title: string
        }
        Update: {
          locale?: string
          page_id?: string
          section_texts?: Json
          share_image_alt?: string
          share_image_id?: string | null
          share_title?: string
          slug?: string
          summary?: string
          texts_md5?: string | null
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "landing_page_publication_translations_page_id_fkey"
            columns: ["page_id"]
            isOneToOne: false
            referencedRelation: "landing_page_publications"
            referencedColumns: ["page_id"]
          },
        ]
      }
      landing_page_publications: {
        Row: {
          first_published_at: string
          page_id: string
          pictures: Json
          published_at: string
          sections: Json
          sections_md5: string | null
        }
        Insert: {
          first_published_at: string
          page_id: string
          pictures?: Json
          published_at: string
          sections: Json
          sections_md5?: string | null
        }
        Update: {
          first_published_at?: string
          page_id?: string
          pictures?: Json
          published_at?: string
          sections?: Json
          sections_md5?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "landing_page_publications_page_id_fkey"
            columns: ["page_id"]
            isOneToOne: true
            referencedRelation: "landing_pages"
            referencedColumns: ["id"]
          },
        ]
      }
      landing_page_translations: {
        Row: {
          is_complete: boolean
          locale: string
          page_id: string
          section_texts: Json
          share_image_alt: string
          share_image_id: string | null
          share_title: string
          slug: string
          summary: string
          texts_md5: string | null
          title: string
        }
        Insert: {
          is_complete?: boolean
          locale: string
          page_id: string
          section_texts?: Json
          share_image_alt?: string
          share_image_id?: string | null
          share_title?: string
          slug?: string
          summary?: string
          texts_md5?: string | null
          title: string
        }
        Update: {
          is_complete?: boolean
          locale?: string
          page_id?: string
          section_texts?: Json
          share_image_alt?: string
          share_image_id?: string | null
          share_title?: string
          slug?: string
          summary?: string
          texts_md5?: string | null
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "landing_page_translations_page_id_fkey"
            columns: ["page_id"]
            isOneToOne: false
            referencedRelation: "landing_pages"
            referencedColumns: ["id"]
          },
        ]
      }
      landing_pages: {
        Row: {
          author_id: string | null
          created_at: string
          id: string
          last_saved_by: string | null
          last_saved_via: string | null
          pictures: Json
          sections: Json
          sections_md5: string | null
          updated_at: string
        }
        Insert: {
          author_id?: string | null
          created_at?: string
          id?: string
          last_saved_by?: string | null
          last_saved_via?: string | null
          pictures?: Json
          sections: Json
          sections_md5?: string | null
          updated_at?: string
        }
        Update: {
          author_id?: string | null
          created_at?: string
          id?: string
          last_saved_by?: string | null
          last_saved_via?: string | null
          pictures?: Json
          sections?: Json
          sections_md5?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "landing_pages_author_id_fkey"
            columns: ["author_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "landing_pages_author_id_fkey"
            columns: ["author_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "landing_pages_last_saved_by_fkey"
            columns: ["last_saved_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "landing_pages_last_saved_by_fkey"
            columns: ["last_saved_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      leaving_feedback: {
        Row: {
          comment: string | null
          created_at: string
          given_by: string | null
          id: string
          reason: Database["public"]["Enums"]["leaving_reason"] | null
          seat_id: string
        }
        Insert: {
          comment?: string | null
          created_at?: string
          given_by?: string | null
          id?: string
          reason?: Database["public"]["Enums"]["leaving_reason"] | null
          seat_id: string
        }
        Update: {
          comment?: string | null
          created_at?: string
          given_by?: string | null
          id?: string
          reason?: Database["public"]["Enums"]["leaving_reason"] | null
          seat_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "leaving_feedback_given_by_fkey"
            columns: ["given_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "leaving_feedback_given_by_fkey"
            columns: ["given_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "leaving_feedback_seat_id_fkey"
            columns: ["seat_id"]
            isOneToOne: false
            referencedRelation: "seats"
            referencedColumns: ["id"]
          },
        ]
      }
      library_article_publication_translations: {
        Row: {
          article_id: string
          body: string
          body_md5: string | null
          locale: string
          summary: string
          title: string
        }
        Insert: {
          article_id: string
          body: string
          body_md5?: string | null
          locale: string
          summary: string
          title: string
        }
        Update: {
          article_id?: string
          body?: string
          body_md5?: string | null
          locale?: string
          summary?: string
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "library_article_publication_translations_article_id_fkey"
            columns: ["article_id"]
            isOneToOne: false
            referencedRelation: "library_article_publications"
            referencedColumns: ["article_id"]
          },
        ]
      }
      library_article_publications: {
        Row: {
          article_id: string
          category: Database["public"]["Enums"]["library_article_category"]
          cover_image_id: string | null
          cover_path: string | null
          first_published_at: string
          published_at: string
        }
        Insert: {
          article_id: string
          category: Database["public"]["Enums"]["library_article_category"]
          cover_image_id?: string | null
          cover_path?: string | null
          first_published_at: string
          published_at: string
        }
        Update: {
          article_id?: string
          category?: Database["public"]["Enums"]["library_article_category"]
          cover_image_id?: string | null
          cover_path?: string | null
          first_published_at?: string
          published_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "library_article_publications_article_id_fkey"
            columns: ["article_id"]
            isOneToOne: true
            referencedRelation: "library_articles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "library_article_publications_cover_image_id_fkey"
            columns: ["cover_image_id"]
            isOneToOne: false
            referencedRelation: "catalogue_images"
            referencedColumns: ["id"]
          },
        ]
      }
      library_article_translations: {
        Row: {
          article_id: string
          body: string
          body_md5: string | null
          is_complete: boolean | null
          locale: string
          summary: string
          title: string
        }
        Insert: {
          article_id: string
          body?: string
          body_md5?: string | null
          is_complete?: boolean | null
          locale: string
          summary?: string
          title: string
        }
        Update: {
          article_id?: string
          body?: string
          body_md5?: string | null
          is_complete?: boolean | null
          locale?: string
          summary?: string
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "library_article_translations_article_id_fkey"
            columns: ["article_id"]
            isOneToOne: false
            referencedRelation: "library_articles"
            referencedColumns: ["id"]
          },
        ]
      }
      library_articles: {
        Row: {
          author_id: string | null
          category:
            | Database["public"]["Enums"]["library_article_category"]
            | null
          cover_image_id: string | null
          cover_path: string | null
          created_at: string
          id: string
          last_saved_by: string | null
          last_saved_via: string | null
          updated_at: string
        }
        Insert: {
          author_id?: string | null
          category?:
            | Database["public"]["Enums"]["library_article_category"]
            | null
          cover_image_id?: string | null
          cover_path?: string | null
          created_at?: string
          id?: string
          last_saved_by?: string | null
          last_saved_via?: string | null
          updated_at?: string
        }
        Update: {
          author_id?: string | null
          category?:
            | Database["public"]["Enums"]["library_article_category"]
            | null
          cover_image_id?: string | null
          cover_path?: string | null
          created_at?: string
          id?: string
          last_saved_by?: string | null
          last_saved_via?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "library_articles_author_id_fkey"
            columns: ["author_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "library_articles_author_id_fkey"
            columns: ["author_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "library_articles_cover_image_id_fkey"
            columns: ["cover_image_id"]
            isOneToOne: false
            referencedRelation: "catalogue_images"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "library_articles_last_saved_by_fkey"
            columns: ["last_saved_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "library_articles_last_saved_by_fkey"
            columns: ["last_saved_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      locations: {
        Row: {
          country_code: string | null
          created_at: string
          depth: number
          external_code: string | null
          geonames_id: number | null
          id: string
          name: string
          name_i18n: Json | null
          parent_id: string | null
          retired_at: string | null
          search_blob: string | null
          type: Database["public"]["Enums"]["location_type"]
          updated_at: string
        }
        Insert: {
          country_code?: string | null
          created_at?: string
          depth?: number
          external_code?: string | null
          geonames_id?: number | null
          id?: string
          name: string
          name_i18n?: Json | null
          parent_id?: string | null
          retired_at?: string | null
          search_blob?: string | null
          type: Database["public"]["Enums"]["location_type"]
          updated_at?: string
        }
        Update: {
          country_code?: string | null
          created_at?: string
          depth?: number
          external_code?: string | null
          geonames_id?: number | null
          id?: string
          name?: string
          name_i18n?: Json | null
          parent_id?: string | null
          retired_at?: string | null
          search_blob?: string | null
          type?: Database["public"]["Enums"]["location_type"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "locations_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
        ]
      }
      marketing_consent_events: {
        Row: {
          consent_type: Database["public"]["Enums"]["marketing_consent_type"]
          created_at: string
          customer_id: string
          granted: boolean
          id: string
          source: string
        }
        Insert: {
          consent_type: Database["public"]["Enums"]["marketing_consent_type"]
          created_at?: string
          customer_id: string
          granted: boolean
          id?: string
          source: string
        }
        Update: {
          consent_type?: Database["public"]["Enums"]["marketing_consent_type"]
          created_at?: string
          customer_id?: string
          granted?: boolean
          id?: string
          source?: string
        }
        Relationships: [
          {
            foreignKeyName: "marketing_consent_events_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketing_consent_events_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      marketing_consents: {
        Row: {
          consent_type: Database["public"]["Enums"]["marketing_consent_type"]
          customer_id: string
          granted: boolean
          updated_at: string
        }
        Insert: {
          consent_type: Database["public"]["Enums"]["marketing_consent_type"]
          customer_id: string
          granted: boolean
          updated_at?: string
        }
        Update: {
          consent_type?: Database["public"]["Enums"]["marketing_consent_type"]
          customer_id?: string
          granted?: boolean
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "marketing_consents_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "marketing_consents_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      minecraft_accounts: {
        Row: {
          minecraft_username: string | null
          minecraft_uuid: string | null
          user_id: string
        }
        Insert: {
          minecraft_username?: string | null
          minecraft_uuid?: string | null
          user_id: string
        }
        Update: {
          minecraft_username?: string | null
          minecraft_uuid?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "minecraft_accounts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "minecraft_accounts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      notification_preferences: {
        Row: {
          channel: Database["public"]["Enums"]["notification_channel"]
          enabled: boolean
          kind: Database["public"]["Enums"]["notification_kind"]
          profile_id: string
          updated_at: string
        }
        Insert: {
          channel: Database["public"]["Enums"]["notification_channel"]
          enabled: boolean
          kind: Database["public"]["Enums"]["notification_kind"]
          profile_id: string
          updated_at?: string
        }
        Update: {
          channel?: Database["public"]["Enums"]["notification_channel"]
          enabled?: boolean
          kind?: Database["public"]["Enums"]["notification_kind"]
          profile_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "notification_preferences_profile_id_fkey"
            columns: ["profile_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "notification_preferences_profile_id_fkey"
            columns: ["profile_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      parent_gamer: {
        Row: {
          created_at: string | null
          gamer_id: string
          id: string
          parent_id: string
          relationship: string | null
        }
        Insert: {
          created_at?: string | null
          gamer_id: string
          id?: string
          parent_id: string
          relationship?: string | null
        }
        Update: {
          created_at?: string | null
          gamer_id?: string
          id?: string
          parent_id?: string
          relationship?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "parent_gamer_gamer_id_fkey"
            columns: ["gamer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "parent_gamer_gamer_id_fkey"
            columns: ["gamer_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "parent_gamer_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "parent_gamer_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      payments: {
        Row: {
          amount_cents: number
          created_at: string
          currency: string
          customer_id: string
          id: string
          metadata: Json
          product_id: string | null
          purpose: Database["public"]["Enums"]["payment_purpose"]
          seat_id: string | null
          stripe_event_id: string
          stripe_invoice_id: string | null
          stripe_payment_intent_id: string | null
        }
        Insert: {
          amount_cents: number
          created_at?: string
          currency: string
          customer_id: string
          id?: string
          metadata?: Json
          product_id?: string | null
          purpose: Database["public"]["Enums"]["payment_purpose"]
          seat_id?: string | null
          stripe_event_id: string
          stripe_invoice_id?: string | null
          stripe_payment_intent_id?: string | null
        }
        Update: {
          amount_cents?: number
          created_at?: string
          currency?: string
          customer_id?: string
          id?: string
          metadata?: Json
          product_id?: string | null
          purpose?: Database["public"]["Enums"]["payment_purpose"]
          seat_id?: string | null
          stripe_event_id?: string
          stripe_invoice_id?: string | null
          stripe_payment_intent_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "payments_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payments_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payments_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payments_seat_id_fkey"
            columns: ["seat_id"]
            isOneToOne: false
            referencedRelation: "seats"
            referencedColumns: ["id"]
          },
        ]
      }
      postal_codes: {
        Row: {
          country_code: string
          location_id: string
          postal_code: string
        }
        Insert: {
          country_code: string
          location_id: string
          postal_code: string
        }
        Update: {
          country_code?: string
          location_id?: string
          postal_code?: string
        }
        Relationships: [
          {
            foreignKeyName: "postal_codes_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
        ]
      }
      product_gamer_photo_consents: {
        Row: {
          consent_type: Database["public"]["Enums"]["gamer_photo_consent_type"]
          product_id: string
        }
        Insert: {
          consent_type: Database["public"]["Enums"]["gamer_photo_consent_type"]
          product_id: string
        }
        Update: {
          consent_type?: Database["public"]["Enums"]["gamer_photo_consent_type"]
          product_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_gamer_photo_consents_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      product_groups: {
        Row: {
          created_at: string
          gedu_note: string | null
          id: string
          name: string | null
          product_id: string
          public_note: string | null
          updated_at: string
          fallback_ordinal: number | null
        }
        Insert: {
          created_at?: string
          gedu_note?: string | null
          id?: string
          name?: string | null
          product_id: string
          public_note?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          gedu_note?: string | null
          id?: string
          name?: string | null
          product_id?: string
          public_note?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_groups_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      product_holiday_calendars: {
        Row: {
          calendar_id: string
          product_id: string
        }
        Insert: {
          calendar_id: string
          product_id: string
        }
        Update: {
          calendar_id?: string
          product_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_holiday_calendars_calendar_id_fkey"
            columns: ["calendar_id"]
            isOneToOne: false
            referencedRelation: "holiday_calendars"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_holiday_calendars_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      product_marketing_consents: {
        Row: {
          consent_type: Database["public"]["Enums"]["marketing_consent_type"]
          product_id: string
        }
        Insert: {
          consent_type: Database["public"]["Enums"]["marketing_consent_type"]
          product_id: string
        }
        Update: {
          consent_type?: Database["public"]["Enums"]["marketing_consent_type"]
          product_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_marketing_consents_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      product_prices: {
        Row: {
          created_at: string
          currency: string
          price_cents: number
          product_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          currency: string
          price_cents: number
          product_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          currency?: string
          price_cents?: number
          product_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_prices_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      product_required_consents: {
        Row: {
          document_slug: string
          product_id: string
        }
        Insert: {
          document_slug: string
          product_id: string
        }
        Update: {
          document_slug?: string
          product_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_required_consents_document_slug_fkey"
            columns: ["document_slug"]
            isOneToOne: false
            referencedRelation: "consent_documents"
            referencedColumns: ["slug"]
          },
          {
            foreignKeyName: "product_required_consents_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      product_seat_changes: {
        Row: {
          changed_at: string
          product_id: string
        }
        Insert: {
          changed_at: string
          product_id: string
        }
        Update: {
          changed_at?: string
          product_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_seat_changes_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: true
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      product_staff_details: {
        Row: {
          created_at: string
          material_url: string | null
          product_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          material_url?: string | null
          product_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          material_url?: string | null
          product_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_staff_details_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: true
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      product_subscription_prices: {
        Row: {
          created_at: string
          currency: string
          product_id: string
          stripe_price_id: string
          unit_amount_cents: number
        }
        Insert: {
          created_at?: string
          currency: string
          product_id: string
          stripe_price_id: string
          unit_amount_cents: number
        }
        Update: {
          created_at?: string
          currency?: string
          product_id?: string
          stripe_price_id?: string
          unit_amount_cents?: number
        }
        Relationships: [
          {
            foreignKeyName: "product_subscription_prices_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      product_translations: {
        Row: {
          created_at: string
          locale: string
          long_description: string | null
          name: string
          product_id: string
          short_description: string
          updated_at: string
          voice_join_instructions: string | null
        }
        Insert: {
          created_at?: string
          locale: string
          long_description?: string | null
          name: string
          product_id: string
          short_description: string
          updated_at?: string
          voice_join_instructions?: string | null
        }
        Update: {
          created_at?: string
          locale?: string
          long_description?: string | null
          name?: string
          product_id?: string
          short_description?: string
          updated_at?: string
          voice_join_instructions?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "product_translations_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      products: {
        Row: {
          assistant_gedu_fee_cents: number | null
          billing_mode: Database["public"]["Enums"]["billing_mode"]
          created_at: string
          created_by: string
          delivery_mode: Database["public"]["Enums"]["delivery_mode"]
          end_date: string | null
          external_voice_url: string | null
          for_gamers: boolean
          for_parents: boolean
          id: string
          image_id: string | null
          image_path: string | null
          invoice_customer_id: string | null
          is_visible: boolean
          location_id: string | null
          max_age: number | null
          min_age: number | null
          municipality_fee_cents: number | null
          primary_gedu_fee_cents: number | null
          product_type: Database["public"]["Enums"]["product_type"]
          region_lock_country: string | null
          registration_opens_at: string
          requires_gamer_creations: boolean
          seat_count: number | null
          soft_max_age: number | null
          soft_min_age: number | null
          spoken_language_code: Database["public"]["Enums"]["spoken_language"]
          start_date: string
          tag: Database["public"]["Enums"]["product_tag"] | null
          timezone: string
          topic: Database["public"]["Enums"]["product_topic"]
          updated_at: string
          voice_room_mode: Database["public"]["Enums"]["voice_room_mode"]
          waitlist_enabled: boolean
          booking_closes_at: string | null
        }
        Insert: {
          assistant_gedu_fee_cents?: number | null
          billing_mode: Database["public"]["Enums"]["billing_mode"]
          created_at?: string
          created_by: string
          delivery_mode: Database["public"]["Enums"]["delivery_mode"]
          end_date?: string | null
          external_voice_url?: string | null
          for_gamers?: boolean
          for_parents?: boolean
          id?: string
          image_id?: string | null
          image_path?: string | null
          invoice_customer_id?: string | null
          is_visible?: boolean
          location_id?: string | null
          max_age?: number | null
          min_age?: number | null
          municipality_fee_cents?: number | null
          primary_gedu_fee_cents?: number | null
          product_type: Database["public"]["Enums"]["product_type"]
          region_lock_country?: string | null
          registration_opens_at: string
          requires_gamer_creations?: boolean
          seat_count?: number | null
          soft_max_age?: number | null
          soft_min_age?: number | null
          spoken_language_code: Database["public"]["Enums"]["spoken_language"]
          start_date: string
          tag?: Database["public"]["Enums"]["product_tag"] | null
          timezone: string
          topic: Database["public"]["Enums"]["product_topic"]
          updated_at?: string
          voice_room_mode?: Database["public"]["Enums"]["voice_room_mode"]
          waitlist_enabled?: boolean
        }
        Update: {
          assistant_gedu_fee_cents?: number | null
          billing_mode?: Database["public"]["Enums"]["billing_mode"]
          created_at?: string
          created_by?: string
          delivery_mode?: Database["public"]["Enums"]["delivery_mode"]
          end_date?: string | null
          external_voice_url?: string | null
          for_gamers?: boolean
          for_parents?: boolean
          id?: string
          image_id?: string | null
          image_path?: string | null
          invoice_customer_id?: string | null
          is_visible?: boolean
          location_id?: string | null
          max_age?: number | null
          min_age?: number | null
          municipality_fee_cents?: number | null
          primary_gedu_fee_cents?: number | null
          product_type?: Database["public"]["Enums"]["product_type"]
          region_lock_country?: string | null
          registration_opens_at?: string
          requires_gamer_creations?: boolean
          seat_count?: number | null
          soft_max_age?: number | null
          soft_min_age?: number | null
          spoken_language_code?: Database["public"]["Enums"]["spoken_language"]
          start_date?: string
          tag?: Database["public"]["Enums"]["product_tag"] | null
          timezone?: string
          topic?: Database["public"]["Enums"]["product_topic"]
          updated_at?: string
          voice_room_mode?: Database["public"]["Enums"]["voice_room_mode"]
          waitlist_enabled?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "products_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_image_id_fkey"
            columns: ["image_id"]
            isOneToOne: false
            referencedRelation: "catalogue_images"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_invoice_customer_id_fkey"
            columns: ["invoice_customer_id"]
            isOneToOne: false
            referencedRelation: "invoice_customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          created_at: string
          currency: string | null
          email: string
          email_verified_at: string | null
          first_name: string
          home_location_id: string | null
          id: string
          last_name: string
          locale: string
          phone: string | null
          registration_marketing_consent: boolean | null
          role: Database["public"]["Enums"]["user_role"]
          signup_intent_id: string | null
          signup_intent_kind: string | null
          spoken_languages: Database["public"]["Enums"]["spoken_language"][]
          updated_at: string
          utm_campaign: string | null
          utm_content: string | null
          utm_medium: string | null
          utm_source: string | null
          utm_term: string | null
        }
        Insert: {
          created_at?: string
          currency?: string | null
          email: string
          email_verified_at?: string | null
          first_name: string
          home_location_id?: string | null
          id: string
          last_name?: string
          locale: string
          phone?: string | null
          registration_marketing_consent?: boolean | null
          role?: Database["public"]["Enums"]["user_role"]
          signup_intent_id?: string | null
          signup_intent_kind?: string | null
          spoken_languages?: Database["public"]["Enums"]["spoken_language"][]
          updated_at?: string
          utm_campaign?: string | null
          utm_content?: string | null
          utm_medium?: string | null
          utm_source?: string | null
          utm_term?: string | null
        }
        Update: {
          created_at?: string
          currency?: string | null
          email?: string
          email_verified_at?: string | null
          first_name?: string
          home_location_id?: string | null
          id?: string
          last_name?: string
          locale?: string
          phone?: string | null
          registration_marketing_consent?: boolean | null
          role?: Database["public"]["Enums"]["user_role"]
          signup_intent_id?: string | null
          signup_intent_kind?: string | null
          spoken_languages?: Database["public"]["Enums"]["spoken_language"][]
          updated_at?: string
          utm_campaign?: string | null
          utm_content?: string | null
          utm_medium?: string | null
          utm_source?: string | null
          utm_term?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "profiles_home_location_id_fkey"
            columns: ["home_location_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
        ]
      }
      roblox_accounts: {
        Row: {
          roblox_user_id: number | null
          roblox_username: string | null
          user_id: string
        }
        Insert: {
          roblox_user_id?: number | null
          roblox_username?: string | null
          user_id: string
        }
        Update: {
          roblox_user_id?: number | null
          roblox_username?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "roblox_accounts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "roblox_accounts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      schedule_slots: {
        Row: {
          created_at: string
          duration_minutes: number
          id: string
          product_id: string
          start_time: string
          updated_at: string
          weekday: number
        }
        Insert: {
          created_at?: string
          duration_minutes: number
          id?: string
          product_id: string
          start_time: string
          updated_at?: string
          weekday: number
        }
        Update: {
          created_at?: string
          duration_minutes?: number
          id?: string
          product_id?: string
          start_time?: string
          updated_at?: string
          weekday?: number
        }
        Relationships: [
          {
            foreignKeyName: "schedule_slots_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      seat_pauses: {
        Row: {
          created_at: string
          end_cause: Database["public"]["Enums"]["pause_end_cause"] | null
          ended_at: string | null
          id: string
          resumes_at: string | null
          seat_id: string
          started_at: string
        }
        Insert: {
          created_at?: string
          end_cause?: Database["public"]["Enums"]["pause_end_cause"] | null
          ended_at?: string | null
          id?: string
          resumes_at?: string | null
          seat_id: string
          started_at: string
        }
        Update: {
          created_at?: string
          end_cause?: Database["public"]["Enums"]["pause_end_cause"] | null
          ended_at?: string | null
          id?: string
          resumes_at?: string | null
          seat_id?: string
          started_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "seat_pauses_seat_fkey"
            columns: ["seat_id"]
            isOneToOne: false
            referencedRelation: "seats"
            referencedColumns: ["id"]
          },
        ]
      }
      seat_placements: {
        Row: {
          created_at: string
          end_cause: Database["public"]["Enums"]["placement_end_cause"] | null
          ended_at: string | null
          ended_by: string | null
          group_id: string
          id: string
          product_id: string
          seat_id: string
          start_cause: Database["public"]["Enums"]["placement_start_cause"]
          started_at: string
          started_by: string | null
        }
        Insert: {
          created_at?: string
          end_cause?: Database["public"]["Enums"]["placement_end_cause"] | null
          ended_at?: string | null
          ended_by?: string | null
          group_id: string
          id?: string
          product_id: string
          seat_id: string
          start_cause: Database["public"]["Enums"]["placement_start_cause"]
          started_at: string
          started_by?: string | null
        }
        Update: {
          created_at?: string
          end_cause?: Database["public"]["Enums"]["placement_end_cause"] | null
          ended_at?: string | null
          ended_by?: string | null
          group_id?: string
          id?: string
          product_id?: string
          seat_id?: string
          start_cause?: Database["public"]["Enums"]["placement_start_cause"]
          started_at?: string
          started_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "seat_placements_ended_by_fkey"
            columns: ["ended_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "seat_placements_ended_by_fkey"
            columns: ["ended_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "seat_placements_group_fkey"
            columns: ["group_id", "product_id"]
            isOneToOne: false
            referencedRelation: "product_groups"
            referencedColumns: ["id", "product_id"]
          },
          {
            foreignKeyName: "seat_placements_seat_fkey"
            columns: ["seat_id", "product_id"]
            isOneToOne: false
            referencedRelation: "seats"
            referencedColumns: ["id", "product_id"]
          },
          {
            foreignKeyName: "seat_placements_started_by_fkey"
            columns: ["started_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "seat_placements_started_by_fkey"
            columns: ["started_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      seats: {
        Row: {
          booking_id: string | null
          created_at: string
          customer_id: string
          end_cause: Database["public"]["Enums"]["seat_end_cause"] | null
          ended_at: string | null
          ended_by: string | null
          enrollment_id: string
          id: string
          participant_id: string
          product_id: string
          session_date: string | null
          start_cause: Database["public"]["Enums"]["seat_start_cause"]
          started_at: string
          started_by: string | null
          is_held: boolean | null
          is_live: boolean | null
          pause_state: Json | null
        }
        Insert: {
          booking_id?: string | null
          created_at?: string
          customer_id: string
          end_cause?: Database["public"]["Enums"]["seat_end_cause"] | null
          ended_at?: string | null
          ended_by?: string | null
          enrollment_id: string
          id?: string
          participant_id: string
          product_id: string
          session_date?: string | null
          start_cause: Database["public"]["Enums"]["seat_start_cause"]
          started_at: string
          started_by?: string | null
        }
        Update: {
          booking_id?: string | null
          created_at?: string
          customer_id?: string
          end_cause?: Database["public"]["Enums"]["seat_end_cause"] | null
          ended_at?: string | null
          ended_by?: string | null
          enrollment_id?: string
          id?: string
          participant_id?: string
          product_id?: string
          session_date?: string | null
          start_cause?: Database["public"]["Enums"]["seat_start_cause"]
          started_at?: string
          started_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "seats_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: false
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "seats_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "seats_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "seats_ended_by_fkey"
            columns: ["ended_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "seats_ended_by_fkey"
            columns: ["ended_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "seats_enrollment_fkey"
            columns: ["enrollment_id", "product_id", "participant_id"]
            isOneToOne: false
            referencedRelation: "enrollments"
            referencedColumns: ["id", "product_id", "participant_id"]
          },
          {
            foreignKeyName: "seats_started_by_fkey"
            columns: ["started_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "seats_started_by_fkey"
            columns: ["started_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      session_attendance: {
        Row: {
          id: string
          participant_id: string
          recorded_at: string
          recorded_by: string | null
          session_id: string
          status: string
        }
        Insert: {
          id?: string
          participant_id: string
          recorded_at?: string
          recorded_by?: string | null
          session_id: string
          status: string
        }
        Update: {
          id?: string
          participant_id?: string
          recorded_at?: string
          recorded_by?: string | null
          session_id?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "session_attendance_participant_id_fkey"
            columns: ["participant_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "session_attendance_participant_id_fkey"
            columns: ["participant_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "session_attendance_recorded_by_fkey"
            columns: ["recorded_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "session_attendance_recorded_by_fkey"
            columns: ["recorded_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "session_attendance_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "group_sessions"
            referencedColumns: ["id"]
          },
        ]
      }
      session_cancellations: {
        Row: {
          cancelled_at: string
          cancelled_by: string
          group_id: string
          reason: string | null
          session_date: string
        }
        Insert: {
          cancelled_at?: string
          cancelled_by: string
          group_id: string
          reason?: string | null
          session_date: string
        }
        Update: {
          cancelled_at?: string
          cancelled_by?: string
          group_id?: string
          reason?: string | null
          session_date?: string
        }
        Relationships: [
          {
            foreignKeyName: "session_cancellations_cancelled_by_fkey"
            columns: ["cancelled_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "session_cancellations_cancelled_by_fkey"
            columns: ["cancelled_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "session_cancellations_group_id_fkey"
            columns: ["group_id"]
            isOneToOne: false
            referencedRelation: "product_groups"
            referencedColumns: ["id"]
          },
        ]
      }
      session_feedback: {
        Row: {
          answers: Json
          created_at: string
          group_id: string
          note: string
          participant_id: string
          session_opens_at: string
          updated_at: string
        }
        Insert: {
          answers?: Json
          created_at?: string
          group_id: string
          note?: string
          participant_id: string
          session_opens_at: string
          updated_at?: string
        }
        Update: {
          answers?: Json
          created_at?: string
          group_id?: string
          note?: string
          participant_id?: string
          session_opens_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "session_feedback_group_id_fkey"
            columns: ["group_id"]
            isOneToOne: false
            referencedRelation: "product_groups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "session_feedback_participant_id_fkey"
            columns: ["participant_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "session_feedback_participant_id_fkey"
            columns: ["participant_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      session_substitution_offers: {
        Row: {
          created_at: string
          gedu_id: string
          id: string
          request_id: string
          responded_at: string
          response: Database["public"]["Enums"]["substitution_offer_response"]
        }
        Insert: {
          created_at?: string
          gedu_id: string
          id?: string
          request_id: string
          responded_at?: string
          response?: Database["public"]["Enums"]["substitution_offer_response"]
        }
        Update: {
          created_at?: string
          gedu_id?: string
          id?: string
          request_id?: string
          responded_at?: string
          response?: Database["public"]["Enums"]["substitution_offer_response"]
        }
        Relationships: [
          {
            foreignKeyName: "session_substitution_offers_gedu_id_fkey"
            columns: ["gedu_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "session_substitution_offers_gedu_id_fkey"
            columns: ["gedu_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "session_substitution_offers_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: false
            referencedRelation: "session_substitution_requests"
            referencedColumns: ["id"]
          },
        ]
      }
      session_substitution_requests: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          created_at: string
          group_id: string
          id: string
          reason: Database["public"]["Enums"]["substitution_reason"]
          reason_note: string | null
          requested_by: string
          role: Database["public"]["Enums"]["gedu_assignment_role"]
          session_date: string
          status: Database["public"]["Enums"]["substitution_request_status"]
          substitute_id: string | null
          updated_at: string
        }
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          created_at?: string
          group_id: string
          id?: string
          reason: Database["public"]["Enums"]["substitution_reason"]
          reason_note?: string | null
          requested_by: string
          role: Database["public"]["Enums"]["gedu_assignment_role"]
          session_date: string
          status?: Database["public"]["Enums"]["substitution_request_status"]
          substitute_id?: string | null
          updated_at?: string
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          created_at?: string
          group_id?: string
          id?: string
          reason?: Database["public"]["Enums"]["substitution_reason"]
          reason_note?: string | null
          requested_by?: string
          role?: Database["public"]["Enums"]["gedu_assignment_role"]
          session_date?: string
          status?: Database["public"]["Enums"]["substitution_request_status"]
          substitute_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "session_substitution_requests_approved_by_fkey"
            columns: ["approved_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "session_substitution_requests_approved_by_fkey"
            columns: ["approved_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "session_substitution_requests_group_id_fkey"
            columns: ["group_id"]
            isOneToOne: false
            referencedRelation: "product_groups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "session_substitution_requests_requested_by_fkey"
            columns: ["requested_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "session_substitution_requests_requested_by_fkey"
            columns: ["requested_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "session_substitution_requests_substitute_id_fkey"
            columns: ["substitute_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "session_substitution_requests_substitute_id_fkey"
            columns: ["substitute_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      site_details: {
        Row: {
          address: string | null
          created_at: string
          location_id: string
          notes: string | null
          updated_at: string
        }
        Insert: {
          address?: string | null
          created_at?: string
          location_id: string
          notes?: string | null
          updated_at?: string
        }
        Update: {
          address?: string | null
          created_at?: string
          location_id?: string
          notes?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "site_details_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: true
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
        ]
      }
      site_staff_details: {
        Row: {
          created_at: string
          location_id: string
          notes: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          location_id: string
          notes?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          location_id?: string
          notes?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "site_staff_details_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: true
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
        ]
      }
      slack_link_tokens: {
        Row: {
          created_at: string
          expires_at: string
          slack_team_id: string
          slack_user_id: string
          slack_username: string
          token_hash: string
        }
        Insert: {
          created_at?: string
          expires_at?: string
          slack_team_id: string
          slack_user_id: string
          slack_username: string
          token_hash: string
        }
        Update: {
          created_at?: string
          expires_at?: string
          slack_team_id?: string
          slack_user_id?: string
          slack_username?: string
          token_hash?: string
        }
        Relationships: []
      }
      slack_links: {
        Row: {
          linked_at: string
          profile_id: string
          slack_team_id: string
          slack_user_id: string
          slack_username: string
        }
        Insert: {
          linked_at?: string
          profile_id: string
          slack_team_id: string
          slack_user_id: string
          slack_username: string
        }
        Update: {
          linked_at?: string
          profile_id?: string
          slack_team_id?: string
          slack_user_id?: string
          slack_username?: string
        }
        Relationships: [
          {
            foreignKeyName: "slack_links_profile_id_fkey"
            columns: ["profile_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "slack_links_profile_id_fkey"
            columns: ["profile_id"]
            isOneToOne: true
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      spotlight_translations: {
        Row: {
          body: string
          locale: string
          spotlight_id: string
          title: string
        }
        Insert: {
          body: string
          locale: string
          spotlight_id: string
          title: string
        }
        Update: {
          body?: string
          locale?: string
          spotlight_id?: string
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "spotlight_translations_spotlight_id_fkey"
            columns: ["spotlight_id"]
            isOneToOne: false
            referencedRelation: "spotlights"
            referencedColumns: ["id"]
          },
        ]
      }
      spotlights: {
        Row: {
          created_at: string
          enabled: boolean
          id: string
          image_id: string | null
          image_path: string | null
        }
        Insert: {
          created_at?: string
          enabled?: boolean
          id?: string
          image_id?: string | null
          image_path?: string | null
        }
        Update: {
          created_at?: string
          enabled?: boolean
          id?: string
          image_id?: string | null
          image_path?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "spotlights_image_id_fkey"
            columns: ["image_id"]
            isOneToOne: false
            referencedRelation: "catalogue_images"
            referencedColumns: ["id"]
          },
        ]
      }
      stripe_processed_events: {
        Row: {
          event_type: string
          processed_at: string
          stripe_event_id: string
        }
        Insert: {
          event_type: string
          processed_at?: string
          stripe_event_id: string
        }
        Update: {
          event_type?: string
          processed_at?: string
          stripe_event_id?: string
        }
        Relationships: []
      }
      substitution_notification_dms: {
        Row: {
          accepted_dm_claimed_at: string | null
          accepted_dm_message_id: string | null
          accepted_dm_sent_at: string | null
          channel_id: string | null
          delivery_error: string | null
          discord_user_id: string | null
          gedu_id: string
          message_id: string | null
          rendered_hash: string | null
          request_id: string
        }
        Insert: {
          accepted_dm_claimed_at?: string | null
          accepted_dm_message_id?: string | null
          accepted_dm_sent_at?: string | null
          channel_id?: string | null
          delivery_error?: string | null
          discord_user_id?: string | null
          gedu_id: string
          message_id?: string | null
          rendered_hash?: string | null
          request_id: string
        }
        Update: {
          accepted_dm_claimed_at?: string | null
          accepted_dm_message_id?: string | null
          accepted_dm_sent_at?: string | null
          channel_id?: string | null
          delivery_error?: string | null
          discord_user_id?: string | null
          gedu_id?: string
          message_id?: string | null
          rendered_hash?: string | null
          request_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "substitution_notification_dms_gedu_id_fkey"
            columns: ["gedu_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "substitution_notification_dms_gedu_id_fkey"
            columns: ["gedu_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "substitution_notification_dms_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: false
            referencedRelation: "session_substitution_requests"
            referencedColumns: ["id"]
          },
        ]
      }
      substitution_notification_outbox: {
        Row: {
          attempts: number
          last_error: string | null
          leased_until: string | null
          next_attempt_at: string
          request_id: string
          seq: number
        }
        Insert: {
          attempts?: number
          last_error?: string | null
          leased_until?: string | null
          next_attempt_at?: string
          request_id: string
          seq?: number
        }
        Update: {
          attempts?: number
          last_error?: string | null
          leased_until?: string | null
          next_attempt_at?: string
          request_id?: string
          seq?: number
        }
        Relationships: [
          {
            foreignKeyName: "substitution_notification_outbox_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: true
            referencedRelation: "session_substitution_requests"
            referencedColumns: ["id"]
          },
        ]
      }
      substitution_notifications: {
        Row: {
          announced_at: string
          drawn_state: Database["public"]["Enums"]["substitution_notification_state"]
          request_id: string
          requester_dm_claimed_at: string | null
          requester_dm_error: string | null
          requester_dm_message_id: string | null
          requester_dm_sent_at: string | null
          slack_channel_id: string | null
          slack_message_ts: string | null
          slack_rendered_hash: string | null
          updated_at: string
        }
        Insert: {
          announced_at: string
          drawn_state: Database["public"]["Enums"]["substitution_notification_state"]
          request_id: string
          requester_dm_claimed_at?: string | null
          requester_dm_error?: string | null
          requester_dm_message_id?: string | null
          requester_dm_sent_at?: string | null
          slack_channel_id?: string | null
          slack_message_ts?: string | null
          slack_rendered_hash?: string | null
          updated_at?: string
        }
        Update: {
          announced_at?: string
          drawn_state?: Database["public"]["Enums"]["substitution_notification_state"]
          request_id?: string
          requester_dm_claimed_at?: string | null
          requester_dm_error?: string | null
          requester_dm_message_id?: string | null
          requester_dm_sent_at?: string | null
          slack_channel_id?: string | null
          slack_message_ts?: string | null
          slack_rendered_hash?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "substitution_notifications_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: true
            referencedRelation: "session_substitution_requests"
            referencedColumns: ["id"]
          },
        ]
      }
      team_profile_translations: {
        Row: {
          created_at: string
          fun_fact: string | null
          locale: string
          long_description: string
          short_description: string
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          fun_fact?: string | null
          locale: string
          long_description?: string
          short_description?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          fun_fact?: string | null
          locale?: string
          long_description?: string
          short_description?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "team_profile_translations_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "team_profiles"
            referencedColumns: ["user_id"]
          },
        ]
      }
      team_profiles: {
        Row: {
          approval_decided_at: string | null
          approval_decided_by: string | null
          approved: boolean
          created_at: string
          nickname: string | null
          opted_in: boolean
          photo_path: string | null
          pick: number | null
          title: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          approval_decided_at?: string | null
          approval_decided_by?: string | null
          approved?: boolean
          created_at?: string
          nickname?: string | null
          opted_in?: boolean
          photo_path?: string | null
          pick?: number | null
          title?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          approval_decided_at?: string | null
          approval_decided_by?: string | null
          approved?: boolean
          created_at?: string
          nickname?: string | null
          opted_in?: boolean
          photo_path?: string | null
          pick?: number | null
          title?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "team_profiles_approval_decided_by_fkey"
            columns: ["approval_decided_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "team_profiles_approval_decided_by_fkey"
            columns: ["approval_decided_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "team_profiles_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "team_profiles_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      testimonial_translations: {
        Row: {
          attribution: string
          locale: string
          quote: string
          testimonial_id: string
        }
        Insert: {
          attribution: string
          locale: string
          quote: string
          testimonial_id: string
        }
        Update: {
          attribution?: string
          locale?: string
          quote?: string
          testimonial_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "testimonial_translations_testimonial_id_fkey"
            columns: ["testimonial_id"]
            isOneToOne: false
            referencedRelation: "testimonials"
            referencedColumns: ["id"]
          },
        ]
      }
      testimonials: {
        Row: {
          created_at: string
          created_by: string | null
          created_via: string | null
          id: string
          last_saved_by: string | null
          last_saved_via: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          created_via?: string | null
          id?: string
          last_saved_by?: string | null
          last_saved_via?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          created_via?: string | null
          id?: string
          last_saved_by?: string | null
          last_saved_via?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "testimonials_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "testimonials_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "testimonials_last_saved_by_fkey"
            columns: ["last_saved_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "testimonials_last_saved_by_fkey"
            columns: ["last_saved_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      verification_email_requests: {
        Row: {
          created_at: string
          id: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "verification_email_requests_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "verification_email_requests_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      voice_private_zone_occupants: {
        Row: {
          created_at: string
          group_id: string
          id: string
          placed_by: string
          session_opens_at: string
          user_id: string
          zone_id: string
        }
        Insert: {
          created_at?: string
          group_id: string
          id?: string
          placed_by: string
          session_opens_at: string
          user_id: string
          zone_id: string
        }
        Update: {
          created_at?: string
          group_id?: string
          id?: string
          placed_by?: string
          session_opens_at?: string
          user_id?: string
          zone_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "voice_private_zone_occupants_group_id_fkey"
            columns: ["group_id"]
            isOneToOne: false
            referencedRelation: "product_groups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "voice_private_zone_occupants_placed_by_fkey"
            columns: ["placed_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "voice_private_zone_occupants_placed_by_fkey"
            columns: ["placed_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "voice_private_zone_occupants_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "voice_private_zone_occupants_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "voice_private_zone_occupants_zone_id_fkey"
            columns: ["zone_id"]
            isOneToOne: false
            referencedRelation: "voice_zones"
            referencedColumns: ["id"]
          },
        ]
      }
      voice_zones: {
        Row: {
          color: string
          created_at: string
          created_by: string
          group_id: string
          icon: string
          id: string
          is_locked: boolean
          name: string | null
          sort_order: number
          updated_at: string
        }
        Insert: {
          color: string
          created_at?: string
          created_by: string
          group_id: string
          icon: string
          id?: string
          is_locked?: boolean
          name?: string | null
          sort_order?: number
          updated_at?: string
        }
        Update: {
          color?: string
          created_at?: string
          created_by?: string
          group_id?: string
          icon?: string
          id?: string
          is_locked?: boolean
          name?: string | null
          sort_order?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "voice_zones_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "voice_zones_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "voice_zones_group_id_fkey"
            columns: ["group_id"]
            isOneToOne: false
            referencedRelation: "product_groups"
            referencedColumns: ["id"]
          },
        ]
      }
      waitlist_entries: {
        Row: {
          booking_id: string | null
          created_at: string
          customer_id: string
          id: string
          participant_id: string
          product_id: string
          seat_offer_expiry_notified_at: string | null
          seat_offer_sent_at: string | null
          session_date: string | null
          waitlisted_at: string
          is_open: boolean | null
          seat_offer_deadline: string | null
        }
        Insert: {
          booking_id?: string | null
          created_at?: string
          customer_id: string
          id?: string
          participant_id: string
          product_id: string
          seat_offer_expiry_notified_at?: string | null
          seat_offer_sent_at?: string | null
          session_date?: string | null
          waitlisted_at: string
        }
        Update: {
          booking_id?: string | null
          created_at?: string
          customer_id?: string
          id?: string
          participant_id?: string
          product_id?: string
          seat_offer_expiry_notified_at?: string | null
          seat_offer_sent_at?: string | null
          session_date?: string | null
          waitlisted_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "waitlist_entries_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: true
            referencedRelation: "bookings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "waitlist_entries_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "waitlist_entries_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "waitlist_entries_participant_id_fkey"
            columns: ["participant_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "waitlist_entries_participant_id_fkey"
            columns: ["participant_id"]
            isOneToOne: false
            referencedRelation: "user_list_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "waitlist_entries_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      whatsapp_contacts: {
        Row: {
          created_at: string
          last_message_at: string
          phone: string
          wa_name: string | null
        }
        Insert: {
          created_at?: string
          last_message_at?: string
          phone: string
          wa_name?: string | null
        }
        Update: {
          created_at?: string
          last_message_at?: string
          phone?: string
          wa_name?: string | null
        }
        Relationships: []
      }
      whatsapp_messages: {
        Row: {
          body: string | null
          created_at: string
          direction: string
          id: string
          message_type: string
          phone: string
          raw_payload: Json | null
          status: string
          status_error: string | null
        }
        Insert: {
          body?: string | null
          created_at?: string
          direction: string
          id: string
          message_type?: string
          phone: string
          raw_payload?: Json | null
          status: string
          status_error?: string | null
        }
        Update: {
          body?: string | null
          created_at?: string
          direction?: string
          id?: string
          message_type?: string
          phone?: string
          raw_payload?: Json | null
          status?: string
          status_error?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "whatsapp_messages_phone_fkey"
            columns: ["phone"]
            isOneToOne: false
            referencedRelation: "whatsapp_contacts"
            referencedColumns: ["phone"]
          },
        ]
      }
    }
    Views: {
      product_list_facets: {
        Row: {
          gedu_ids: string[] | null
          municipalities: Json | null
          product_count: number | null
          product_type: Database["public"]["Enums"]["product_type"] | null
          spoken_language_codes:
            | Database["public"]["Enums"]["spoken_language"][]
            | null
          weekdays: number[] | null
        }
        Relationships: []
      }
      user_list_entries: {
        Row: {
          certified: boolean | null
          created_at: string | null
          criminal_record_check_passed: boolean | null
          currency: string | null
          email: string | null
          email_verified_at: string | null
          family_search_blob: string | null
          first_name: string | null
          home_location_id: string | null
          id: string | null
          last_name: string | null
          linked_gamers: Json | null
          locale: string | null
          phone: string | null
          qualifications:
            | Database["public"]["Enums"]["gedu_qualification"][]
            | null
          registration_marketing_consent: boolean | null
          role: Database["public"]["Enums"]["user_role"] | null
          signup_intent_id: string | null
          signup_intent_kind: string | null
          spoken_languages:
            | Database["public"]["Enums"]["spoken_language"][]
            | null
          updated_at: string | null
          utm_campaign: string | null
          utm_content: string | null
          utm_medium: string | null
          utm_source: string | null
          utm_term: string | null
        }
        Insert: {
          certified?: never
          created_at?: string | null
          criminal_record_check_passed?: never
          currency?: string | null
          email?: string | null
          email_verified_at?: string | null
          family_search_blob?: never
          first_name?: string | null
          home_location_id?: string | null
          id?: string | null
          last_name?: string | null
          linked_gamers?: never
          locale?: string | null
          phone?: string | null
          qualifications?: never
          registration_marketing_consent?: boolean | null
          role?: Database["public"]["Enums"]["user_role"] | null
          signup_intent_id?: string | null
          signup_intent_kind?: string | null
          spoken_languages?:
            | Database["public"]["Enums"]["spoken_language"][]
            | null
          updated_at?: string | null
          utm_campaign?: string | null
          utm_content?: string | null
          utm_medium?: string | null
          utm_source?: string | null
          utm_term?: string | null
        }
        Update: {
          certified?: never
          created_at?: string | null
          criminal_record_check_passed?: never
          currency?: string | null
          email?: string | null
          email_verified_at?: string | null
          family_search_blob?: never
          first_name?: string | null
          home_location_id?: string | null
          id?: string | null
          last_name?: string | null
          linked_gamers?: never
          locale?: string | null
          phone?: string | null
          qualifications?: never
          registration_marketing_consent?: boolean | null
          role?: Database["public"]["Enums"]["user_role"] | null
          signup_intent_id?: string | null
          signup_intent_kind?: string | null
          spoken_languages?:
            | Database["public"]["Enums"]["spoken_language"][]
            | null
          updated_at?: string | null
          utm_campaign?: string | null
          utm_content?: string | null
          utm_medium?: string | null
          utm_source?: string | null
          utm_term?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "profiles_home_location_id_fkey"
            columns: ["home_location_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Functions: {
      _list_column_grants: {
        Args: { p_grantee: string }
        Returns: {
          column_name: string
          privilege_type: string
          table_name: string
        }[]
      }
      _list_cron_jobs: {
        Args: never
        Returns: {
          command: string
          jobname: string
          schedule: string
        }[]
      }
      _list_function_authorization_surface: {
        Args: never
        Returns: {
          anon_access: boolean
          argument_names: string[]
          authenticated_access: boolean
          body: string
          function_language: string
          function_name: string
          is_security_definer: boolean
          is_strict: boolean
        }[]
      }
      _list_policy_expressions: {
        Args: never
        Returns: {
          expression: string
          policy_name: string
          table_name: string
        }[]
      }
      _list_replicated_tables: {
        Args: never
        Returns: {
          replica_identity: string
          table_name: string
        }[]
      }
      _list_security_definer_without_search_path: {
        Args: never
        Returns: {
          function_name: string
        }[]
      }
      _list_table_grants: {
        Args: { p_grantee: string }
        Returns: {
          privilege_type: string
          table_name: string
        }[]
      }
      _list_tables_without_rls: {
        Args: never
        Returns: {
          table_name: string
        }[]
      }
      _list_views: {
        Args: never
        Returns: {
          anon_select: boolean
          authenticated_select: boolean
          kind: string
          security_invoker: boolean
          view_name: string
        }[]
      }
      accept_gedu_contract: { Args: { p_version: string }; Returns: string }
      add_group_session_image: {
        Args: {
          p_group_id: string
          p_height: number
          p_max_images: number
          p_session_date: string
          p_width: number
        }
        Returns: string
      }
      admin_add_to_waitlist: {
        Args: {
          p_participant_id: string
          p_product_id: string
          p_session_date: string
        }
        Returns: Json
      }
      admin_enroll_participant: {
        Args: {
          p_participant_id: string
          p_product_id: string
          p_session_date?: string
        }
        Returns: Json
      }
      admin_move_dated_seat: {
        Args: { p_seat_id: string; p_session_date: string }
        Returns: Json
      }
      admin_move_seat: {
        Args: {
          p_expected_source_product_id: string
          p_group_id?: string
          p_seat_id: string
          p_target_product_id: string
        }
        Returns: Json
      }
      admin_move_waitlist_entry: {
        Args: { p_session_date: string; p_waitlist_entry_id: string }
        Returns: Json
      }
      admin_remove_seat: {
        Args: { p_product_id: string; p_seat_id: string }
        Returns: Json
      }
      admin_remove_waitlist_entry: {
        Args: { p_product_id: string; p_waitlist_entry_id: string }
        Returns: Json
      }
      admin_set_product_gamer_photo_consents: {
        Args: {
          p_consent_types: Database["public"]["Enums"]["gamer_photo_consent_type"][]
          p_product_id: string
        }
        Returns: undefined
      }
      admin_set_product_marketing_consents: {
        Args: {
          p_consent_types: Database["public"]["Enums"]["marketing_consent_type"][]
          p_product_id: string
        }
        Returns: undefined
      }
      admin_switch_club: {
        Args: {
          p_expected_source_product_id: string
          p_expected_stripe_price_id: string
          p_group_id?: string
          p_seat_id: string
          p_stripe_price_id: string
          p_target_product_id: string
        }
        Returns: Json
      }
      apply_group_changes: {
        Args: {
          p_added_groups?: Json
          p_deleted_group_ids?: string[]
          p_gedu_assignments_added?: Json
          p_gedu_assignments_removed?: Json
          p_product_id: string
          p_renamed_groups?: Json
          p_seat_moves?: Json
          p_trainees_added?: Json
          p_trainees_removed?: Json
        }
        Returns: Json
      }
      approve_session_substitution_offer: {
        Args: { p_offer_id: string }
        Returns: Json
      }
      approve_session_substitution_offer_for_slack_user: {
        Args: { p_offer_id: string; p_slack_user_id: string }
        Returns: Json
      }
      approve_substitution_offer_as: {
        Args: { p_admin_id: string; p_offer_id: string }
        Returns: Json
      }
      assert_admin: { Args: never; Returns: undefined }
      assert_can_delete_session_image: {
        Args: { p_image_id: string }
        Returns: string
      }
      assert_role: {
        Args: { p_role: Database["public"]["Enums"]["user_role"] }
        Returns: undefined
      }
      assert_self: { Args: { p_user_id: string }; Returns: undefined }
      auth_user_clean_for_sign_up: {
        Args: { p_email: string; p_user_id: string }
        Returns: boolean
      }
      auth_user_for_email: { Args: { p_email: string }; Returns: string }
      auth_user_provider_verified_email: {
        Args: { p_email: string; p_user_id: string }
        Returns: boolean
      }
      auth_user_sign_up_state: {
        Args: { p_user_id: string }
        Returns: {
          email: string
          has_profile: boolean
          is_clean: boolean
        }[]
      }
      bind_klaviyo_profile: {
        Args: { p_customer_id: string; p_klaviyo_profile_id: string }
        Returns: string
      }
      bookable_dated_seat: {
        Args: {
          p_admin: boolean
          p_participant_id: string
          p_product_id: string
          p_session_date: string
        }
        Returns: undefined
      }
      booking_closes_at: {
        Args: { "": Database["public"]["Tables"]["products"]["Row"] }
        Returns: {
          error: true
        } & "the function public.booking_closes_at with parameter or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache"
      }
      can_edit_team_profile: { Args: { p_user_id: string }; Returns: boolean }
      can_read_product: { Args: { p_product_id: string }; Returns: boolean }
      cancel_my_enrollment: {
        Args: {
          p_comment?: string
          p_enrollment_id: string
          p_reason?: Database["public"]["Enums"]["leaving_reason"]
        }
        Returns: Json
      }
      cancel_session: {
        Args: { p_group_id: string; p_reason?: string; p_session_date: string }
        Returns: Json
      }
      cascade_withdraw_orphaned_substitution_requests: {
        Args: { p_group_id: string; p_session_date: string }
        Returns: undefined
      }
      chat_body_mentions_are_roster: {
        Args: { p_body: string; p_channel_id: string }
        Returns: boolean
      }
      chat_caller_is_locked: {
        Args: { p_channel_id: string }
        Returns: boolean
      }
      chat_channel_roster_ids: {
        Args: { p_channel_id: string }
        Returns: string[]
      }
      check_guide_file: {
        Args: { p_byte_size: number; p_file_name: string; p_locale: string }
        Returns: undefined
      }
      check_guide_label: { Args: { p_label: string }; Returns: undefined }
      check_testimonial_version: {
        Args: { p_attribution: string; p_locale: string; p_quote: string }
        Returns: undefined
      }
      claim_expired_seat_offer_notifications: {
        Args: { p_waitlist_entry_id?: string }
        Returns: Json
      }
      claim_group_session_report_email: {
        Args: { p_group_id: string; p_session_date: string }
        Returns: Json
      }
      claim_klaviyo_event_jobs: {
        Args: { p_customer_ids?: string[]; p_limit: number }
        Returns: {
          customer_id: string
          event_id: string
          kind: Database["public"]["Enums"]["klaviyo_event_kind"]
        }[]
      }
      claim_klaviyo_profile_jobs: {
        Args: { p_customer_ids?: string[]; p_limit: number }
        Returns: {
          consent_carry_owed: boolean
          customer_id: string
          seq: number
        }[]
      }
      claim_substitution_notification_jobs: {
        Args: { p_limit: number; p_request_ids?: string[] }
        Returns: {
          request_id: string
          seq: number
        }[]
      }
      clear_session_substitution: {
        Args: { p_request_id: string }
        Returns: Json
      }
      clone_landing_page: {
        Args: { p_id: string; p_versions: Json }
        Returns: string
      }
      confirm_booking: {
        Args: { p_booking_id: string; p_checkout_session_id?: string }
        Returns: Json
      }
      consent_answer_totals: {
        Args: { p_from: string; p_to: string }
        Returns: {
          answer: Database["public"]["Enums"]["consent_answer"]
          count: number
          page: string
        }[]
      }
      consume_discord_link_token: { Args: { p_token: string }; Returns: string }
      consume_slack_link_token: { Args: { p_token: string }; Returns: string }
      count_consent_answer: {
        Args: {
          p_answer: Database["public"]["Enums"]["consent_answer"]
          p_page?: string
        }
        Returns: undefined
      }
      count_held_seats: {
        Args: { p_ends_at?: string; p_product_id: string; p_starts_at: string }
        Returns: number
      }
      create_booking: {
        Args: {
          p_consented_documents?: string[]
          p_currency: string
          p_customer_id: string
          p_participant_id: string
          p_product_id: string
          p_purchase_shape: string
          p_school_of_gaming_marketing_opt_in?: boolean
          p_session_date?: string
          p_utm_campaign?: string
          p_utm_content?: string
          p_utm_medium?: string
          p_utm_source?: string
          p_utm_term?: string
        }
        Returns: Json
      }
      create_gamer: {
        Args: {
          p_birth_month: number
          p_birth_year: number
          p_first_name: string
          p_gamer_id: string
          p_gender?: Database["public"]["Enums"]["gender_type"]
          p_guardian_attested?: boolean
          p_last_name: string
          p_parent_id: string
          p_sign_in?: Database["public"]["Enums"]["gamer_sign_in"]
        }
        Returns: undefined
      }
      create_gedu: {
        Args: {
          p_expected_email?: string
          p_first_name: string
          p_last_name: string
          p_locale: string
          p_location_ids: string[]
          p_minecraft_username: string
          p_minecraft_uuid: string
          p_phone: string
          p_roblox_user_id: string
          p_roblox_username: string
          p_spoken_languages: Database["public"]["Enums"]["spoken_language"][]
          p_user_id: string
          p_utm_campaign?: string
          p_utm_content?: string
          p_utm_medium?: string
          p_utm_source?: string
          p_utm_term?: string
        }
        Returns: undefined
      }
      create_guide: {
        Args: {
          p_byte_size: number
          p_file_name: string
          p_id: string
          p_label: string
          p_locale: string
          p_storage_path: string
        }
        Returns: string
      }
      create_holiday_calendar: {
        Args: { p_breaks: Json; p_name: string }
        Returns: string
      }
      create_invoice_customer: {
        Args: {
          p_billing_cadence: Database["public"]["Enums"]["invoice_billing_cadence"]
          p_city: string
          p_country_code?: string
          p_fennoa_customer_no: string
          p_invoice_name: string
          p_invoice_text?: string
          p_postal_code: string
          p_street: string
          p_your_reference?: string
        }
        Returns: string
      }
      create_landing_page: {
        Args: { p_sections: Json; p_versions: Json }
        Returns: string
      }
      create_library_article: {
        Args: {
          p_category?: Database["public"]["Enums"]["library_article_category"]
          p_cover_image_id?: string
          p_versions: Json
        }
        Returns: string
      }
      create_parent: {
        Args: {
          p_consent_document_slugs?: string[]
          p_expected_email?: string
          p_first_name: string
          p_home_location_id?: string
          p_last_name: string
          p_locale: string
          p_marketing_consent?: boolean
          p_phone?: string
          p_signup_intent_id?: string
          p_signup_intent_kind?: string
          p_user_id: string
          p_utm_campaign?: string
          p_utm_content?: string
          p_utm_medium?: string
          p_utm_source?: string
          p_utm_term?: string
        }
        Returns: undefined
      }
      create_product: {
        Args: {
          p_assistant_gedu_fee_cents?: number
          p_billing_mode: Database["public"]["Enums"]["billing_mode"]
          p_delivery_mode: Database["public"]["Enums"]["delivery_mode"]
          p_end_date?: string
          p_external_voice_url?: string
          p_for_gamers: boolean
          p_for_parents: boolean
          p_holiday_calendar_ids?: string[]
          p_invoice_customer_id?: string
          p_is_visible?: boolean
          p_location_id?: string
          p_material_url?: string
          p_max_age?: number
          p_min_age?: number
          p_municipality_fee_cents?: number
          p_prices?: Json
          p_primary_gedu_fee_cents?: number
          p_product_type: Database["public"]["Enums"]["product_type"]
          p_region_lock_country?: string
          p_registration_opens_at: string
          p_required_consent_slugs?: string[]
          p_requires_gamer_creations?: boolean
          p_schedule_slots?: Json
          p_seat_count?: number
          p_soft_max_age?: number
          p_soft_min_age?: number
          p_spoken_language_code: Database["public"]["Enums"]["spoken_language"]
          p_start_date?: string
          p_tag?: Database["public"]["Enums"]["product_tag"]
          p_timezone: string
          p_topic: Database["public"]["Enums"]["product_topic"]
          p_translations: Json
          p_voice_room_mode?: Database["public"]["Enums"]["voice_room_mode"]
          p_waitlist_enabled?: boolean
        }
        Returns: string
      }
      create_spotlight: {
        Args: { p_enabled: boolean; p_image_id?: string; p_versions: Json }
        Returns: string
      }
      create_testimonial: { Args: { p_versions: Json }; Returns: string }
      dated_booking_closes_at: {
        Args: { p_product_id: string; p_session_date: string }
        Returns: string
      }
      dated_seat_period: {
        Args: { p_product_id: string; p_session_date: string }
        Returns: Record<string, unknown>
      }
      db_clock: { Args: never; Returns: string }
      decline_session_substitution: {
        Args: { p_request_id: string }
        Returns: Json
      }
      decline_session_substitution_for_discord_user: {
        Args: { p_discord_user_id: string; p_request_id: string }
        Returns: Json
      }
      delete_group_session_image: {
        Args: { p_image_id: string }
        Returns: undefined
      }
      delete_leftover_auth_user: { Args: { p_email: string }; Returns: string }
      delete_leftover_auth_user_by_id: {
        Args: { p_user_id: string }
        Returns: string
      }
      delete_spotlight: { Args: { p_id: string }; Returns: undefined }
      demote_to_waitlist: {
        Args: { p_seat_id: string; p_session_date?: string }
        Returns: Json
      }
      derive_group_session_window: {
        Args: { p_group_id: string; p_session_date: string }
        Returns: unknown
      }
      discord_acting_gedu: {
        Args: { p_discord_user_id: string }
        Returns: string
      }
      drop_dead_waitlist_entry: {
        Args: { p_participant_id: string; p_product_id: string }
        Returns: undefined
      }
      edit_chat_message: {
        Args: { p_body: string; p_id: string }
        Returns: string
      }
      effective_status: {
        Args: { p_product_id: string }
        Returns: Database["public"]["Enums"]["effective_product_status"]
      }
      end_passed_dated_seat: {
        Args: { p_participant_id: string; p_product_id: string }
        Returns: undefined
      }
      end_seat: {
        Args: {
          p_actor_id?: string
          p_cause: Database["public"]["Enums"]["seat_end_cause"]
          p_seat_id: string
        }
        Returns: Json
      }
      enqueue_klaviyo_event: {
        Args: {
          p_customer_id: string
          p_facts?: Json
          p_kind: Database["public"]["Enums"]["klaviyo_event_kind"]
          p_occurred_at: string
          p_product_id: string
          p_source_id: string
          p_unique_id?: string
        }
        Returns: undefined
      }
      enqueue_klaviyo_parents_of_gamer: {
        Args: { p_gamer_id: string }
        Returns: undefined
      }
      enqueue_klaviyo_parents_of_location: {
        Args: { p_location_id: string }
        Returns: undefined
      }
      enqueue_klaviyo_parents_of_product: {
        Args: { p_product_id: string }
        Returns: undefined
      }
      enqueue_klaviyo_profiles: {
        Args: { p_customer_ids: string[] }
        Returns: undefined
      }
      enqueue_passed_substitution_notifications: {
        Args: never
        Returns: number
      }
      enqueue_substitution_notification: {
        Args: { p_request_id: string }
        Returns: undefined
      }
      ensure_chat_channel: {
        Args: { p_group_id: string }
        Returns: {
          created_at: string
          group_id: string
          id: string
          session_ends_at: string
          session_opens_at: string
          type: Database["public"]["Enums"]["chat_channel_type"]
        }[]
        SetofOptions: {
          from: "*"
          to: "chat_channels"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      ensure_group_session: {
        Args: { p_group_id: string; p_session_date: string }
        Returns: string
      }
      erase_enrollments: {
        Args: { p_enrollment_ids: string[] }
        Returns: number
      }
      fallback_ordinal: {
        Args: { "": Database["public"]["Tables"]["product_groups"]["Row"] }
        Returns: {
          error: true
        } & "the function public.fallback_ordinal with parameter or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache"
      }
      file_klaviyo_profiles: {
        Args: { p_customer_ids: string[] }
        Returns: undefined
      }
      file_session_substitution_request: {
        Args: {
          p_gedu_id: string
          p_group_id: string
          p_reason: Database["public"]["Enums"]["substitution_reason"]
          p_reason_note: string
          p_session_date: string
        }
        Returns: Json
      }
      file_unbound_klaviyo_parents: {
        Args: { p_customer_ids: string[] }
        Returns: number
      }
      file_unbound_klaviyo_parents_with_due_events: {
        Args: never
        Returns: number
      }
      finish_klaviyo_event_job: {
        Args: { p_error?: string; p_event_id: string }
        Returns: undefined
      }
      finish_klaviyo_profile_job: {
        Args: { p_customer_id: string; p_error?: string; p_seq: number }
        Returns: boolean
      }
      finish_substitution_notification_job: {
        Args: { p_error?: string; p_request_id: string; p_seq: number }
        Returns: boolean
      }
      forfeit_password: { Args: { p_user_id: string }; Returns: undefined }
      gedu_assigned_products: {
        Args: { p_gedu_id: string }
        Returns: {
          group_count: number
          group_id: string
          kind: string
          last_session_date: string
          participant_count: number
          product: Json
          substitution_cancelled: boolean
          substitution_date: string
          substitution_ends_at: string
          substitution_starts_at: string
          upcoming_sessions: Json
        }[]
      }
      gedu_assignment_summaries: {
        Args: { p_epoch_date: string; p_gedu_id: string }
        Returns: Json
      }
      gedu_covers_product_site: {
        Args: { p_gedu_id: string; p_product_id: string }
        Returns: boolean
      }
      gedu_holds_live_substitution_on_group: {
        Args: { p_group_id: string }
        Returns: boolean
      }
      gedu_holds_seat_at_session: {
        Args: { p_gedu_id: string; p_group_id: string; p_session_date: string }
        Returns: boolean
      }
      gedu_holds_session_qualifications: {
        Args: { p_gedu_id: string; p_group_id: string }
        Returns: boolean
      }
      gedu_holds_unexpired_ended_assignment: {
        Args: { p_gedu_id: string; p_group_id: string; p_session_date: string }
        Returns: boolean
      }
      gedu_holds_unexpired_substitution: {
        Args: { p_gedu_id: string; p_group_id: string; p_session_date: string }
        Returns: boolean
      }
      gedu_invoicing_document: {
        Args: { p_gedu_id: string; p_month_start: string }
        Returns: Json
      }
      gedu_is_expected_at_session: {
        Args: { p_gedu_id: string; p_group_id: string; p_session_date: string }
        Returns: boolean
      }
      gedu_live_substitution_requests: {
        Args: { p_gedu_id: string }
        Returns: Json
      }
      gedu_may_substitute_session: {
        Args: {
          p_absent_gedu_id: string
          p_gedu_id: string
          p_group_id: string
          p_session_date: string
        }
        Returns: boolean
      }
      gedu_speaks_session_language: {
        Args: { p_gedu_id: string; p_group_id: string }
        Returns: boolean
      }
      gedu_substitutes_group: { Args: { p_group_id: string }; Returns: boolean }
      gedu_substitutes_session: {
        Args: { p_group_id: string; p_session_date: string }
        Returns: boolean
      }
      gedu_teaches_gamer: { Args: { p_gamer_id: string }; Returns: boolean }
      gedu_teaches_group: { Args: { p_group_id: string }; Returns: boolean }
      gedu_teaches_group_product: {
        Args: { p_group_id: string }
        Returns: boolean
      }
      gedu_trains_group: { Args: { p_group_id: string }; Returns: boolean }
      gedu_unexpired_ended_assignment_dates: {
        Args: { p_gedu_id: string; p_group_id: string }
        Returns: {
          session_date: string
        }[]
      }
      gedu_writes_group_session: {
        Args: { p_group_id: string; p_session_date: string }
        Returns: boolean
      }
      get_admin_consent_answer_totals: {
        Args: { p_from: string; p_to: string }
        Returns: {
          answer: Database["public"]["Enums"]["consent_answer"]
          count: number
          page: string
        }[]
      }
      get_admin_dashboard: { Args: never; Returns: Json }
      get_admin_for_slack_user: {
        Args: { p_slack_user_id: string }
        Returns: Json
      }
      get_admin_gedu_invoicing: {
        Args: { p_month_start: string }
        Returns: Json
      }
      get_admin_klaviyo_profile_id: {
        Args: { p_customer_id: string }
        Returns: string
      }
      get_admin_municipality_invoicing: {
        Args: { p_month_start: string }
        Returns: Json
      }
      get_admin_product_sessions: {
        Args: { p_product_id: string }
        Returns: Json
      }
      get_admin_session_feedback: {
        Args: { p_from: string; p_to: string; p_window_before_minutes: number }
        Returns: Json
      }
      get_admin_substitution_requests: { Args: never; Returns: Json }
      get_assigned_products_for_discord_user: {
        Args: { p_discord_user_id: string }
        Returns: {
          group_count: number
          group_id: string
          kind: string
          last_session_date: string
          participant_count: number
          product: Json
          substitution_cancelled: boolean
          substitution_date: string
          substitution_ends_at: string
          substitution_starts_at: string
          upcoming_sessions: Json
        }[]
      }
      get_chat_channel_roster: {
        Args: { p_channel_id: string }
        Returns: {
          first_name: string
          id: string
          is_trainee: boolean
          role: Database["public"]["Enums"]["user_role"]
        }[]
      }
      get_gedu_assigned_product: {
        Args: { p_group_id?: string; p_product_id: string }
        Returns: Json
      }
      get_gedu_assignment_summaries_for_discord_user: {
        Args: { p_discord_user_id: string; p_epoch_date?: string }
        Returns: Json
      }
      get_gedu_for_discord_user: {
        Args: { p_discord_user_id: string }
        Returns: Json
      }
      get_gedu_group_feed: { Args: { p_group_id: string }; Returns: Json }
      get_gedus_covering_product: {
        Args: { p_product_id: string }
        Returns: string[]
      }
      get_group_staff_overlay: { Args: { p_group_id: string }; Returns: Json }
      get_guide_download_files: {
        Args: { p_guide_id: string }
        Returns: {
          byte_size: number
          file_name: string
          locale: string
          storage_path: string
        }[]
      }
      get_klaviyo_events: {
        Args: { p_event_ids: string[] }
        Returns: {
          customer_id: string
          event_id: string
          kind: Database["public"]["Enums"]["klaviyo_event_kind"]
          occurred_at: string
          properties: Json
          unique_id: string
        }[]
      }
      get_klaviyo_parent_snapshots: {
        Args: { p_customer_ids: string[] }
        Returns: {
          customer_id: string
          snapshot: Json
        }[]
      }
      get_klaviyo_profile_links: {
        Args: { p_customer_ids: string[] }
        Returns: {
          customer_id: string
          klaviyo_profile_id: string
        }[]
      }
      get_live_substitution_requests_for_discord_user: {
        Args: { p_discord_user_id: string }
        Returns: Json
      }
      get_my_assigned_products: {
        Args: never
        Returns: {
          group_count: number
          group_id: string
          kind: string
          last_session_date: string
          participant_count: number
          product: Json
          substitution_cancelled: boolean
          substitution_date: string
          substitution_ends_at: string
          substitution_starts_at: string
          upcoming_sessions: Json
        }[]
      }
      get_my_enrollment_subscription_states: {
        Args: never
        Returns: {
          cancel_at: string
          current_period_end: string
          enrollment_id: string
          first_session_back_at: string
          paused: boolean
          payment_problem: boolean
          seat_id: string
          status: string
        }[]
      }
      get_my_family_product_feed: {
        Args: { p_enrollment_id: string }
        Returns: Json
      }
      get_my_gamers: {
        Args: never
        Returns: {
          created_at: string
          currency: string | null
          email: string
          email_verified_at: string | null
          first_name: string
          home_location_id: string | null
          id: string
          last_name: string
          locale: string
          phone: string | null
          registration_marketing_consent: boolean | null
          role: Database["public"]["Enums"]["user_role"]
          signup_intent_id: string | null
          signup_intent_kind: string | null
          spoken_languages: Database["public"]["Enums"]["spoken_language"][]
          updated_at: string
          utm_campaign: string | null
          utm_content: string | null
          utm_medium: string | null
          utm_source: string | null
          utm_term: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "profiles"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      get_my_gedu_assignment_summaries: {
        Args: { p_epoch_date?: string }
        Returns: Json
      }
      get_my_gedu_invoicing: { Args: { p_month_start: string }; Returns: Json }
      get_my_live_substitution_requests: { Args: never; Returns: Json }
      get_my_parents: {
        Args: never
        Returns: {
          created_at: string
          currency: string | null
          email: string
          email_verified_at: string | null
          first_name: string
          home_location_id: string | null
          id: string
          last_name: string
          locale: string
          phone: string | null
          registration_marketing_consent: boolean | null
          role: Database["public"]["Enums"]["user_role"]
          signup_intent_id: string | null
          signup_intent_kind: string | null
          spoken_languages: Database["public"]["Enums"]["spoken_language"][]
          updated_at: string
          utm_campaign: string | null
          utm_content: string | null
          utm_medium: string | null
          utm_source: string | null
          utm_term: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "profiles"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      get_my_planned_sessions: {
        Args: never
        Returns: {
          cancelled: boolean
          ends_at: string
          enrollment_id: string
          paused: boolean
          session_date: string
          starts_at: string
        }[]
      }
      get_my_waitlist_positions: {
        Args: never
        Returns: {
          waitlist_entry_id: string
          waitlist_position: number
        }[]
      }
      get_oauth_client: {
        Args: { p_id: string }
        Returns: {
          client_name: string
          client_uri: string
          created_at: string
          deleted_at: string
          id: string
          logo_uri: string
        }[]
      }
      get_open_substitution_requests: { Args: never; Returns: Json }
      get_product_groups_with_details: {
        Args: { p_product_id: string }
        Returns: Json
      }
      get_product_seat_counts: {
        Args: { p_product_ids: string[] }
        Returns: {
          held_count: number
          product_id: string
          waitlist_count: number
        }[]
      }
      get_product_sessions_board: {
        Args: { p_product_id: string; p_weeks_past_horizon?: number }
        Returns: Json
      }
      get_public_team_profile: {
        Args: { p_user_id: string }
        Returns: {
          created_at: string
          first_name: string
          last_name: string
          nickname: string
          photo_version: string
          pick: number
          role: Database["public"]["Enums"]["user_role"]
          spoken_languages: Database["public"]["Enums"]["spoken_language"][]
          title: string
          translations: Json
          user_id: string
        }[]
      }
      get_session_cancellations_in_effect: {
        Args: { p_group_ids: string[] }
        Returns: {
          group_id: string
          session_date: string
        }[]
      }
      get_session_seat_counts: {
        Args: { p_product_id: string; p_weeks_past_horizon?: number }
        Returns: {
          cancelled: boolean
          ends_at: string
          held_count: number
          session_date: string
          starts_at: string
          waitlist_count: number
        }[]
      }
      get_substitution_notification_snapshot: {
        Args: { p_request_id: string }
        Returns: Json
      }
      get_trainee_assigned_product: {
        Args: { p_group_id?: string; p_product_id: string }
        Returns: Json
      }
      get_trainee_group_feed: { Args: { p_group_id: string }; Returns: Json }
      get_trainee_group_overlay: { Args: { p_group_id: string }; Returns: Json }
      get_user_role: {
        Args: never
        Returns: Database["public"]["Enums"]["user_role"]
      }
      get_waitlist_position: {
        Args: { p_waitlist_entry_id: string }
        Returns: number
      }
      group_assignments_at: {
        Args: { p_at: string; p_group_id: string }
        Returns: {
          gedu_id: string
          role: Database["public"]["Enums"]["gedu_assignment_role"]
        }[]
      }
      group_final_session_date: {
        Args: { p_group_id: string }
        Returns: string
      }
      group_members_during: {
        Args: { p_ends_at: string; p_group_id: string; p_starts_at: string }
        Returns: {
          participant_id: string
          seat_id: string
        }[]
      }
      group_members_now: {
        Args: { p_group_id: string }
        Returns: {
          customer_id: string
          participant_id: string
          placed_at: string
          seat_id: string
          seat_started_at: string
        }[]
      }
      group_next_session_date: { Args: { p_group_id: string }; Returns: string }
      group_open_session_windows: {
        Args: { p_at?: string; p_group_id: string }
        Returns: {
          cancelled: boolean
          closes_at: string
          ends_at: string
          opens_at: string
          session_date: string
          starts_at: string
        }[]
      }
      group_panel_person_document: {
        Args: { p_customer_id: string; p_participant_id: string }
        Returns: Json
      }
      group_placements_document: { Args: { p_group_id: string }; Returns: Json }
      group_placements_during: {
        Args: { p_ends_at: string; p_group_id: string; p_starts_at: string }
        Returns: {
          participant_id: string
          seat_id: string
        }[]
      }
      group_session_access_ends_at: {
        Args: { p_group_id: string; p_session_date: string }
        Returns: string
      }
      group_session_date_is_holiday: {
        Args: { p_group_id: string; p_session_date: string }
        Returns: boolean
      }
      group_session_date_is_scheduled: {
        Args: { p_group_id: string; p_session_date: string }
        Returns: boolean
      }
      group_session_date_is_writable: {
        Args: { p_group_id: string; p_session_date: string }
        Returns: boolean
      }
      group_session_ends_at: {
        Args: { p_group_id: string; p_session_date: string }
        Returns: string
      }
      group_session_is_cancelled: {
        Args: { p_group_id: string; p_session_date: string }
        Returns: boolean
      }
      group_session_register_size: {
        Args: { p_group_id: string; p_session_date: string }
        Returns: number
      }
      group_session_starts_at: {
        Args: { p_group_id: string; p_session_date: string }
        Returns: string
      }
      group_upcoming_planned_sessions: {
        Args: { p_group_id: string }
        Returns: Json
      }
      hide_chat_message: { Args: { p_id: string }; Returns: string }
      holds_booking_up: {
        Args: {
          p_ended_at: string
          p_product_id: string
          p_session_date: string
        }
        Returns: boolean
      }
      holds_place_in_group: { Args: { p_group_id: string }; Returns: boolean }
      holds_place_on_product: {
        Args: { p_product_id: string }
        Returns: boolean
      }
      holiday_breaks_document: {
        Args: { p_from: string; p_product_id: string; p_to: string }
        Returns: Json
      }
      holiday_change_impact: {
        Args: { p_after: unknown[]; p_before: unknown[]; p_product_id: string }
        Returns: Json
      }
      immutable_unaccent: { Args: { p_value: string }; Returns: string }
      is_admin: { Args: never; Returns: boolean }
      is_chat_channel_member: {
        Args: { p_channel_id: string }
        Returns: boolean
      }
      is_chat_channel_moderator: {
        Args: { p_channel_id: string }
        Returns: boolean
      }
      is_held: {
        Args: { "": Database["public"]["Tables"]["seats"]["Row"] }
        Returns: {
          error: true
        } & "the function public.is_held with parameter or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache"
      }
      is_held_placement: { Args: { p_ended_at: string }; Returns: boolean }
      is_held_seat: { Args: { p_ended_at: string }; Returns: boolean }
      is_live: {
        Args: { "": Database["public"]["Tables"]["seats"]["Row"] }
        Returns: {
          error: true
        } & "the function public.is_live with parameter or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache"
      }
      is_live_seat: {
        Args: { p_ended_at: string; p_started_at: string }
        Returns: boolean
      }
      is_no_charge: {
        Args: { p_mode: Database["public"]["Enums"]["billing_mode"] }
        Returns: boolean
      }
      is_open: {
        Args: { "": Database["public"]["Tables"]["waitlist_entries"]["Row"] }
        Returns: {
          error: true
        } & "the function public.is_open with parameter or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache"
      }
      is_parent_of: { Args: { gamer_uuid: string }; Returns: boolean }
      is_placed_in_planned_session_window: {
        Args: { p_group_id: string; p_opens_at: string }
        Returns: boolean
      }
      is_placed_in_session_window: {
        Args: { p_closes_at: string; p_group_id: string; p_opens_at: string }
        Returns: boolean
      }
      is_public_team_photo: { Args: { p_name: string }; Returns: boolean }
      is_seat_pause_overdue: { Args: { p_seat_id: string }; Returns: boolean }
      is_seat_paused: { Args: { p_seat_id: string }; Returns: boolean }
      is_subscription_shaped: {
        Args: {
          p_mode: Database["public"]["Enums"]["billing_mode"]
          p_type: Database["public"]["Enums"]["product_type"]
        }
        Returns: boolean
      }
      is_voice_group_member: { Args: { p_group_id: string }; Returns: boolean }
      is_voice_group_moderator: {
        Args: { p_group_id: string }
        Returns: boolean
      }
      join_product_waitlist: {
        Args: {
          p_consented_documents?: string[]
          p_participant_id: string
          p_product_id: string
          p_school_of_gaming_marketing_opt_in?: boolean
          p_session_date?: string
          p_utm_campaign?: string
          p_utm_content?: string
          p_utm_medium?: string
          p_utm_source?: string
          p_utm_term?: string
        }
        Returns: Json
      }
      join_waitlist: {
        Args: {
          p_consented_documents?: string[]
          p_customer_id: string
          p_participant_id: string
          p_product_id: string
          p_school_of_gaming_marketing_opt_in?: boolean
          p_session_date?: string
          p_utm_campaign?: string
          p_utm_content?: string
          p_utm_medium?: string
          p_utm_source?: string
          p_utm_term?: string
        }
        Returns: Json
      }
      kick_klaviyo_sync: { Args: never; Returns: undefined }
      kick_klaviyo_sync_once: { Args: never; Returns: undefined }
      kick_substitution_notification_sync: { Args: never; Returns: undefined }
      kick_substitution_notification_sync_if_due: {
        Args: never
        Returns: undefined
      }
      klaviyo_product_document: {
        Args: { p_product_id: string }
        Returns: Json
      }
      klaviyo_seat_holder_facts: {
        Args: { p_customer_id: string; p_participant_id: string }
        Returns: Json
      }
      landing_button_is_valid: { Args: { p_button: Json }; Returns: boolean }
      landing_sections_problem: { Args: { p_sections: Json }; Returns: string }
      landing_sections_repointed: {
        Args: { p_from: string; p_sections: Json; p_to: string }
        Returns: Json
      }
      landing_sections_without_image: {
        Args: { p_image: string; p_sections: Json }
        Returns: Json
      }
      landing_text_is_written: { Args: { p_value: Json }; Returns: boolean }
      landing_texts_for_sections: {
        Args: { p_section_texts: Json; p_sections: Json }
        Returns: Json
      }
      landing_version_missing: {
        Args: {
          p_section_texts: Json
          p_sections: Json
          p_slug: string
          p_summary: string
          p_title: string
        }
        Returns: string[]
      }
      leave_my_waitlist_spot: {
        Args: { p_waitlist_entry_id: string }
        Returns: Json
      }
      leftover_auth_user_for_email: {
        Args: { p_email: string }
        Returns: string
      }
      list_landing_page_guides: {
        Args: { p_page_id: string }
        Returns: {
          guide_id: string
        }[]
      }
      list_landing_page_testimonials: {
        Args: { p_page_id: string }
        Returns: {
          testimonial_id: string
          versions: Json
        }[]
      }
      list_public_team_profiles: {
        Args: never
        Returns: {
          created_at: string
          first_name: string
          last_name: string
          nickname: string
          photo_version: string
          pick: number
          role: Database["public"]["Enums"]["user_role"]
          spoken_languages: Database["public"]["Enums"]["spoken_language"][]
          title: string
          translations: Json
          user_id: string
        }[]
      }
      load_holiday_calendar_breaks: {
        Args: { p_breaks: Json; p_calendar_id: string }
        Returns: undefined
      }
      location_lineage: {
        Args: { p_location_id: string }
        Returns: {
          distance: number
          location_id: string
        }[]
      }
      location_search_blob: {
        Args: { p_external_code: string; p_name: string; p_name_i18n: Json }
        Returns: string
      }
      location_search_separator: { Args: never; Returns: string }
      lock_clean_sign_up_row: {
        Args: { p_expected_email: string; p_user_id: string }
        Returns: undefined
      }
      lock_group_session_key: {
        Args: { p_group_id: string; p_session_date: string }
        Returns: undefined
      }
      mark_chat_image_stored: { Args: { p_id: string }; Returns: string }
      offer_session_substitution: {
        Args: { p_request_id: string }
        Returns: Json
      }
      offer_session_substitution_for_discord_user: {
        Args: { p_discord_user_id: string; p_request_id: string }
        Returns: Json
      }
      pause_state: {
        Args: { "": Database["public"]["Tables"]["seats"]["Row"] }
        Returns: {
          error: true
        } & "the function public.pause_state with parameter or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache"
      }
      pin_is_set: { Args: never; Returns: boolean }
      planned_group_sessions: {
        Args: { p_from: string; p_product_id: string; p_to: string }
        Returns: {
          cancelled_group_ids: string[]
          ends_at: string
          session_date: string
          starts_at: string
        }[]
      }
      planned_session_dates: {
        Args: {
          p_from: string
          p_include_holidays?: boolean
          p_product_id: string
          p_to: string
        }
        Returns: {
          ends_at: string
          holiday_break_id: string
          session_date: string
          starts_at: string
        }[]
      }
      planned_session_period: {
        Args: { p_product_id: string; p_session_date: string }
        Returns: Record<string, unknown>
      }
      planned_sessions_document: {
        Args: { p_product_id: string; p_to: string }
        Returns: Json
      }
      preview_holiday_calendar_change: {
        Args: { p_breaks: Json; p_calendar_id: string }
        Returns: Json
      }
      product_holiday_breaks: {
        Args: { p_from: string; p_product_id: string; p_to: string }
        Returns: {
          break_id: string
          calendar_id: string
          end_date: string
          start_date: string
        }[]
      }
      product_required_qualifications: {
        Args: {
          p_product_type: Database["public"]["Enums"]["product_type"]
          p_tag?: Database["public"]["Enums"]["product_tag"]
        }
        Returns: Database["public"]["Enums"]["gedu_qualification"][]
      }
      product_session_is_cancelled: {
        Args: { p_product_id: string; p_session_date: string }
        Returns: boolean
      }
      promote_from_waitlist: {
        Args: {
          p_group_id?: string
          p_session_date?: string
          p_waitlist_entry_id: string
        }
        Returns: Json
      }
      publish_landing_page: { Args: { p_id: string }; Returns: string }
      publish_library_article: { Args: { p_id: string }; Returns: string }
      record_account_consents: {
        Args: { p_customer_id: string; p_document_slugs: string[] }
        Returns: number
      }
      record_attendance: {
        Args: {
          p_group_id: string
          p_participant_id: string
          p_session_date: string
          p_status: string
        }
        Returns: Json
      }
      record_klaviyo_consent_carry: {
        Args: { p_customer_id: string }
        Returns: undefined
      }
      record_required_consents: {
        Args: {
          p_accepted_by: string
          p_consented_documents: string[]
          p_customer_id: string
          p_participant_id: string
          p_product_id: string
        }
        Returns: undefined
      }
      refuse_closed_date: {
        Args: { p_product_id: string; p_session_date: string }
        Returns: undefined
      }
      refuse_trial_bookings_off_plan: {
        Args: { p_already_run: string[]; p_product_ids: string[] }
        Returns: undefined
      }
      refuse_unmarked_session: {
        Args: { p_participant_id: string; p_product_id: string }
        Returns: undefined
      }
      remove_guide_file: {
        Args: { p_id: string; p_locale: string }
        Returns: string
      }
      remove_landing_page_version: {
        Args: { p_id: string; p_locale: string }
        Returns: string
      }
      remove_testimonial_version: {
        Args: { p_id: string; p_locale: string }
        Returns: string
      }
      replace_product_holiday_calendars: {
        Args: { p_calendar_ids: string[]; p_product_id: string }
        Returns: undefined
      }
      replace_spotlight_versions: {
        Args: { p_id: string; p_versions: Json }
        Returns: undefined
      }
      replace_testimonial_versions: {
        Args: { p_id: string; p_versions: Json }
        Returns: undefined
      }
      repoint_landing_images: {
        Args: { p_from: string; p_to: string }
        Returns: number
      }
      repoint_library_covers: {
        Args: { p_from: string; p_to: string }
        Returns: number
      }
      repoint_spotlight_images: {
        Args: { p_from: string; p_to: string }
        Returns: number
      }
      request_gamer_verification_email: {
        Args: { p_gamer_id: string }
        Returns: boolean
      }
      request_my_verification_email: { Args: never; Returns: boolean }
      request_session_substitution: {
        Args: {
          p_group_id: string
          p_reason?: Database["public"]["Enums"]["substitution_reason"]
          p_reason_note?: string
          p_session_date: string
        }
        Returns: Json
      }
      request_session_substitution_for_discord_user: {
        Args: {
          p_discord_user_id: string
          p_group_id: string
          p_reason?: Database["public"]["Enums"]["substitution_reason"]
          p_reason_note?: string
          p_session_date: string
        }
        Returns: Json
      }
      require_discord_linked_gedu: {
        Args: { p_discord_user_id: string }
        Returns: string
      }
      require_slack_linked_admin: {
        Args: { p_slack_user_id: string }
        Returns: string
      }
      resolve_my_enrollment: { Args: { p_id: string }; Returns: string }
      respond_seat_offer: {
        Args: {
          p_accept: boolean
          p_offer_sent_at: string
          p_waitlist_entry_id: string
        }
        Returns: Json
      }
      respond_to_session_substitution: {
        Args: {
          p_gedu_id: string
          p_request_id: string
          p_response: Database["public"]["Enums"]["substitution_offer_response"]
        }
        Returns: Json
      }
      restore_chat_message: { Args: { p_id: string }; Returns: undefined }
      restore_session: {
        Args: { p_group_id: string; p_session_date: string }
        Returns: boolean
      }
      save_guide_file: {
        Args: {
          p_byte_size: number
          p_file_name: string
          p_id: string
          p_locale: string
          p_storage_path: string
        }
        Returns: string
      }
      save_guide_label: {
        Args: { p_id: string; p_label: string }
        Returns: string
      }
      save_holiday_calendar: {
        Args: { p_breaks: Json; p_id: string; p_name: string }
        Returns: string
      }
      save_landing_page: {
        Args: { p_id: string; p_sections: Json; p_versions: Json }
        Returns: string
      }
      save_landing_page_structure: {
        Args: { p_id: string; p_sections: Json }
        Returns: string
      }
      save_landing_page_version: {
        Args: {
          p_default_slug?: string
          p_id: string
          p_locale: string
          p_section_texts?: Json
          p_share_image_alt?: string
          p_share_image_id?: string
          p_share_title?: string
          p_slug?: string
          p_summary?: string
          p_title: string
        }
        Returns: string
      }
      save_library_article: {
        Args: {
          p_category?: Database["public"]["Enums"]["library_article_category"]
          p_cover_image_id?: string
          p_id: string
          p_versions: Json
        }
        Returns: string
      }
      save_library_article_version: {
        Args: {
          p_body: string
          p_id: string
          p_locale: string
          p_summary: string
          p_title: string
        }
        Returns: string
      }
      save_spotlight: {
        Args: {
          p_enabled: boolean
          p_id: string
          p_image_id?: string
          p_versions: Json
        }
        Returns: string
      }
      save_team_profile: {
        Args: {
          p_nickname?: string
          p_opted_in?: boolean
          p_photo_path?: string
          p_pick?: number
          p_title?: string
          p_translations: Json
          p_user_id: string
        }
        Returns: string
      }
      save_testimonial: {
        Args: { p_id: string; p_versions: Json }
        Returns: string
      }
      save_testimonial_version: {
        Args: {
          p_attribution: string
          p_id: string
          p_locale: string
          p_quote: string
        }
        Returns: string
      }
      search_locations: {
        Args: {
          p_country?: string
          p_limit?: number
          p_query: string
          p_types?: Database["public"]["Enums"]["location_type"][]
        }
        Returns: Json
      }
      seat_first_session_back_at: {
        Args: { p_seat_id: string }
        Returns: string
      }
      seat_offer_deadline: {
        Args: { "": Database["public"]["Tables"]["waitlist_entries"]["Row"] }
        Returns: {
          error: true
        } & "the function public.seat_offer_deadline with parameter or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache"
      }
      seat_pause_effective_end: {
        Args: { p_ended_at: string; p_resumes_at: string }
        Returns: string
      }
      seat_pause_resume_grace: { Args: never; Returns: string }
      seat_paused_throughout: {
        Args: { p_ends_at: string; p_seat_id: string; p_starts_at: string }
        Returns: boolean
      }
      seat_pauses_document: { Args: { p_seat_id: string }; Returns: Json }
      sells_seats_by_session: {
        Args: { p_product_type: Database["public"]["Enums"]["product_type"] }
        Returns: boolean
      }
      send_chat_image_message: {
        Args: {
          p_channel_id: string
          p_height: number
          p_id: string
          p_reply_to_message_id?: string
          p_width: number
        }
        Returns: string
      }
      send_chat_message: {
        Args: {
          p_body: string
          p_channel_id: string
          p_id: string
          p_reply_to_message_id?: string
        }
        Returns: string
      }
      send_seat_offer: { Args: { p_waitlist_entry_id: string }; Returns: Json }
      session_cancellation_document: {
        Args: {
          p_cancellation: Database["public"]["Tables"]["session_cancellations"]["Row"]
          p_include_detail: boolean
        }
        Returns: Json
      }
      session_plan_horizon: {
        Args: { p_at_least?: string; p_group_id?: string; p_product_id: string }
        Returns: string
      }
      session_product_document: {
        Args: { p_product: Database["public"]["Tables"]["products"]["Row"] }
        Returns: Json
      }
      session_room_placements: {
        Args: { p_closes_at: string; p_group_id: string; p_opens_at: string }
        Returns: {
          participant_id: string
          seat_id: string
        }[]
      }
      set_chat_lock: {
        Args: { p_channel_id: string; p_locked: boolean; p_user_id: string }
        Returns: undefined
      }
      set_gamer_group_creations: {
        Args: {
          p_creations: Json
          p_group_id: string
          p_participant_id: string
        }
        Returns: Json
      }
      set_gamer_group_note: {
        Args: { p_group_id: string; p_note: string; p_participant_id: string }
        Returns: Json
      }
      set_gamer_photo_consent: {
        Args: {
          p_consent_type: Database["public"]["Enums"]["gamer_photo_consent_type"]
          p_gamer_id: string
          p_granted: boolean
          p_source: string
        }
        Returns: undefined
      }
      set_gedu_certified: {
        Args: { p_certified: boolean; p_gedu_id: string }
        Returns: undefined
      }
      set_gedu_criminal_record_check: {
        Args: { p_gedu_id: string; p_passed: boolean }
        Returns: undefined
      }
      set_gedu_qualification: {
        Args: {
          p_gedu_id: string
          p_held: boolean
          p_qualification: Database["public"]["Enums"]["gedu_qualification"]
        }
        Returns: undefined
      }
      set_group_member_minecraft: {
        Args: {
          p_minecraft_username: string
          p_minecraft_uuid: string
          p_participant_id: string
        }
        Returns: Json
      }
      set_group_member_roblox: {
        Args: {
          p_participant_id: string
          p_roblox_user_id?: number
          p_roblox_username: string
        }
        Returns: Json
      }
      set_group_notes: {
        Args: { p_gedu_note: string; p_group_id: string; p_public_note: string }
        Returns: Json
      }
      set_group_session_notes: {
        Args: {
          p_gedu_note: string
          p_group_id: string
          p_report: string
          p_session_date: string
        }
        Returns: Json
      }
      set_library_article_category: {
        Args: {
          p_category?: Database["public"]["Enums"]["library_article_category"]
          p_id: string
        }
        Returns: string
      }
      set_library_article_cover: {
        Args: { p_cover_image_id?: string; p_id: string }
        Returns: string
      }
      set_marketing_consent: {
        Args: {
          p_consent_type: Database["public"]["Enums"]["marketing_consent_type"]
          p_granted: boolean
          p_source: string
        }
        Returns: undefined
      }
      set_my_pin: { Args: { p_pin: string }; Returns: undefined }
      set_notification_preference: {
        Args: {
          p_channel: Database["public"]["Enums"]["notification_channel"]
          p_enabled: boolean
          p_kind: Database["public"]["Enums"]["notification_kind"]
        }
        Returns: undefined
      }
      set_pin_for_user: {
        Args: { p_pin: string; p_user_id: string }
        Returns: undefined
      }
      set_product_holiday_calendars: {
        Args: { p_calendar_ids: string[]; p_product_id: string }
        Returns: undefined
      }
      set_product_required_consents: {
        Args: { p_product_id: string; p_slugs: string[] }
        Returns: undefined
      }
      set_session_substitution: {
        Args: {
          p_absent_gedu_id: string
          p_group_id: string
          p_reason?: Database["public"]["Enums"]["substitution_reason"]
          p_reason_note?: string
          p_session_date: string
          p_sub_gedu_id: string
        }
        Returns: Json
      }
      set_site_notes: {
        Args: {
          p_gedu_note: string
          p_location_id: string
          p_public_note: string
        }
        Returns: Json
      }
      set_team_profile_approval: {
        Args: { p_approved: boolean; p_user_id: string }
        Returns: undefined
      }
      settle_klaviyo_consent_carry: {
        Args: { p_customer_id: string }
        Returns: undefined
      }
      start_seat: {
        Args: {
          p_actor_id: string
          p_booking_id: string
          p_cause: Database["public"]["Enums"]["seat_start_cause"]
          p_customer_id: string
          p_group_id: string
          p_participant_id: string
          p_product_id: string
          p_session_date?: string
        }
        Returns: Record<string, unknown>
      }
      submit_help_request: {
        Args: { p_message: string; p_user_id: string }
        Returns: boolean
      }
      submit_my_help_request: { Args: { p_message: string }; Returns: boolean }
      substitution_request_document: {
        Args: {
          p_include_reason: boolean
          p_request: Database["public"]["Tables"]["session_substitution_requests"]["Row"]
          p_reveal_requester?: boolean
          p_viewer_id: string
        }
        Returns: Json
      }
      sync_seat_pause: {
        Args: {
          p_paused_since?: string
          p_resumes_at?: string
          p_scheduled_for?: string
          p_seat_id: string
        }
        Returns: Json
      }
      toggle_chat_reaction: {
        Args: { p_code: string; p_message_id: string }
        Returns: boolean
      }
      trial_booking_horizon: { Args: never; Returns: string }
      trial_bookings_off_plan: {
        Args: { p_product_id: string }
        Returns: string[]
      }
      trial_dates_already_run: {
        Args: { p_product_ids: string[] }
        Returns: string[]
      }
      unbind_klaviyo_profile: {
        Args: { p_customer_id: string; p_klaviyo_profile_id: string }
        Returns: boolean
      }
      unplaced_seats_now: {
        Args: { p_product_id: string }
        Returns: {
          customer_id: string
          participant_id: string
          seat_id: string
          seat_started_at: string
        }[]
      }
      unpublish_landing_page: { Args: { p_id: string }; Returns: string }
      unpublish_library_article: { Args: { p_id: string }; Returns: string }
      upcoming_seat_id: {
        Args: { p_participant_id: string; p_product_id: string }
        Returns: string
      }
      update_holiday_calendar: {
        Args: { p_breaks: Json; p_id: string; p_name: string }
        Returns: undefined
      }
      update_invoice_customer: {
        Args: {
          p_billing_cadence: Database["public"]["Enums"]["invoice_billing_cadence"]
          p_city: string
          p_country_code?: string
          p_fennoa_customer_no: string
          p_id: string
          p_invoice_name: string
          p_invoice_text?: string
          p_postal_code: string
          p_street: string
          p_your_reference?: string
        }
        Returns: string
      }
      update_product: {
        Args: {
          p_assistant_gedu_fee_cents?: number
          p_billing_mode: Database["public"]["Enums"]["billing_mode"]
          p_delivery_mode: Database["public"]["Enums"]["delivery_mode"]
          p_end_date?: string
          p_external_voice_url?: string
          p_for_gamers: boolean
          p_for_parents: boolean
          p_holiday_calendar_ids?: string[]
          p_id: string
          p_invoice_customer_id?: string
          p_is_visible?: boolean
          p_location_id?: string
          p_material_url?: string
          p_max_age?: number
          p_min_age?: number
          p_municipality_fee_cents?: number
          p_prices?: Json
          p_primary_gedu_fee_cents?: number
          p_region_lock_country?: string
          p_registration_opens_at: string
          p_required_consent_slugs?: string[]
          p_requires_gamer_creations?: boolean
          p_schedule_slots?: Json
          p_seat_count?: number
          p_soft_max_age?: number
          p_soft_min_age?: number
          p_spoken_language_code: Database["public"]["Enums"]["spoken_language"]
          p_start_date?: string
          p_tag?: Database["public"]["Enums"]["product_tag"]
          p_timezone: string
          p_topic: Database["public"]["Enums"]["product_topic"]
          p_translations: Json
          p_voice_room_mode?: Database["public"]["Enums"]["voice_room_mode"]
          p_waitlist_enabled?: boolean
        }
        Returns: string
      }
      verify_my_pin: { Args: { p_pin: string }; Returns: boolean }
      verify_pin_for_any: {
        Args: { p_pin: string; p_user_ids: string[] }
        Returns: string
      }
      waitlist_entry_is_open: {
        Args: { p_product_id: string; p_session_date: string }
        Returns: boolean
      }
      waitlist_position: {
        Args: { p_waitlist_entry_id: string }
        Returns: number
      }
      was_seated_at_a_session: {
        Args: { "": Database["public"]["Tables"]["enrollments"]["Row"] }
        Returns: {
          error: true
        } & "the function public.was_seated_at_a_session with parameter or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache"
      }
      withdraw_session_substitution_request: {
        Args: { p_request_id: string }
        Returns: Json
      }
      withdraw_session_substitution_request_as_admin: {
        Args: { p_request_id: string }
        Returns: Json
      }
      write_landing_page_version: {
        Args: {
          p_default_slug: string
          p_id: string
          p_locale: string
          p_section_texts: Json
          p_share_image_alt: string
          p_share_image_id: string
          p_share_title: string
          p_slug: string
          p_summary: string
          p_title: string
        }
        Returns: undefined
      }
    }
    Enums: {
      assignment_end_cause: "unassigned" | "role_changed"
      assignment_start_cause: "assigned" | "role_changed"
      billing_mode: "paid" | "free" | "external_contract"
      booking_status: "pending" | "settled" | "duplicate"
      catalogue_image_purpose:
        | "product"
        | "library_cover"
        | "landing_image"
        | "landing_square_image"
        | "landing_portrait_image"
        | "spotlight_image"
      chat_channel_type: "group_session"
      consent_answer: "all" | "analytics_only" | "marketing_only" | "none"
      delivery_mode: "online" | "in_person" | "hybrid"
      effective_product_status: "pending" | "running" | "completed"
      gamer_photo_consent_type: "lynx_educate"
      gamer_sign_in: "parent" | "username" | "email"
      gedu_assignment_role: "primary" | "assistant"
      gedu_qualification: "neuroinclusive" | "consumer_products"
      gender_type: "boy" | "girl" | "non_binary"
      invoice_billing_cadence: "monthly" | "quarterly" | "half_yearly"
      klaviyo_event_kind:
        | "account_created"
        | "enrolled"
        | "waitlisted"
        | "seat_offered"
        | "cancelled"
        | "session"
      leaving_reason:
        | "too_expensive"
        | "schedule_doesnt_fit"
        | "friends_left"
        | "gedu_mismatch"
        | "not_what_we_expected"
        | "moving_to_another_club"
        | "technical_problems"
        | "outgrown"
        | "other"
      library_article_category:
        | "online_safety"
        | "screen_time"
        | "learning"
        | "games_explained"
        | "for_schools"
      location_type: "country" | "region" | "municipality" | "district" | "site"
      marketing_consent_type: "school_of_gaming" | "lynx_educate"
      notification_channel: "email"
      notification_kind: "session_report_copy"
      pause_end_cause: "resumed" | "seat_ended"
      payment_purpose:
        | "bundle"
        | "subscription_invoice"
        | "single_payment"
        | "reservation_duplicate"
      placement_end_cause: "regrouped" | "seat_ended"
      placement_start_cause: "with_seat" | "regrouped" | "unknown"
      product_tag: "neuroinclusive" | "beginner" | "advanced"
      product_topic:
        | "minecraft_java"
        | "minecraft_education"
        | "minecraft_bedrock"
        | "fortnite"
        | "roblox_studio"
        | "pokemon_go"
        | "rocket_league"
        | "creator_studio"
        | "programming"
        | "ai"
        | "esports"
        | "game_studio"
        | "digital_safety"
      product_type:
        | "consumer_club"
        | "municipality_club"
        | "camp"
        | "event"
        | "trial"
      seat_end_cause:
        | "subscription_cancelled"
        | "admin_removed"
        | "parent_left"
        | "demoted_to_waitlist"
        | "club_switched"
        | "moved"
        | "session_over"
      seat_start_cause:
        | "booked"
        | "admin_enrolled"
        | "promoted_from_waitlist"
        | "seat_offer_accepted"
        | "club_switched"
        | "moved"
        | "adopted"
        | "unknown"
      spoken_language: "fi" | "sv" | "en" | "fr"
      substitution_notification_state:
        | "open"
        | "filled"
        | "withdrawn"
        | "cancelled"
        | "past"
      substitution_offer_response: "offer" | "decline"
      substitution_reason: "sick" | "other"
      substitution_request_status: "open" | "substituted" | "withdrawn"
      user_role: "admin" | "customer" | "gamer" | "gedu"
      voice_room_mode: "sogverse" | "external" | "none"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      assignment_end_cause: ["unassigned", "role_changed"],
      assignment_start_cause: ["assigned", "role_changed"],
      billing_mode: ["paid", "free", "external_contract"],
      booking_status: ["pending", "settled", "duplicate"],
      catalogue_image_purpose: [
        "product",
        "library_cover",
        "landing_image",
        "landing_square_image",
        "landing_portrait_image",
        "spotlight_image",
      ],
      chat_channel_type: ["group_session"],
      consent_answer: ["all", "analytics_only", "marketing_only", "none"],
      delivery_mode: ["online", "in_person", "hybrid"],
      effective_product_status: ["pending", "running", "completed"],
      gamer_photo_consent_type: ["lynx_educate"],
      gamer_sign_in: ["parent", "username", "email"],
      gedu_assignment_role: ["primary", "assistant"],
      gedu_qualification: ["neuroinclusive", "consumer_products"],
      gender_type: ["boy", "girl", "non_binary"],
      invoice_billing_cadence: ["monthly", "quarterly", "half_yearly"],
      klaviyo_event_kind: [
        "account_created",
        "enrolled",
        "waitlisted",
        "seat_offered",
        "cancelled",
        "session",
      ],
      leaving_reason: [
        "too_expensive",
        "schedule_doesnt_fit",
        "friends_left",
        "gedu_mismatch",
        "not_what_we_expected",
        "moving_to_another_club",
        "technical_problems",
        "outgrown",
        "other",
      ],
      library_article_category: [
        "online_safety",
        "screen_time",
        "learning",
        "games_explained",
        "for_schools",
      ],
      location_type: ["country", "region", "municipality", "district", "site"],
      marketing_consent_type: ["school_of_gaming", "lynx_educate"],
      notification_channel: ["email"],
      notification_kind: ["session_report_copy"],
      pause_end_cause: ["resumed", "seat_ended"],
      payment_purpose: [
        "bundle",
        "subscription_invoice",
        "single_payment",
        "reservation_duplicate",
      ],
      placement_end_cause: ["regrouped", "seat_ended"],
      placement_start_cause: ["with_seat", "regrouped", "unknown"],
      product_tag: ["neuroinclusive", "beginner", "advanced"],
      product_topic: [
        "minecraft_java",
        "minecraft_education",
        "minecraft_bedrock",
        "fortnite",
        "roblox_studio",
        "pokemon_go",
        "rocket_league",
        "creator_studio",
        "programming",
        "ai",
        "esports",
        "game_studio",
        "digital_safety",
      ],
      product_type: [
        "consumer_club",
        "municipality_club",
        "camp",
        "event",
        "trial",
      ],
      seat_end_cause: [
        "subscription_cancelled",
        "admin_removed",
        "parent_left",
        "demoted_to_waitlist",
        "club_switched",
        "moved",
        "session_over",
      ],
      seat_start_cause: [
        "booked",
        "admin_enrolled",
        "promoted_from_waitlist",
        "seat_offer_accepted",
        "club_switched",
        "moved",
        "adopted",
        "unknown",
      ],
      spoken_language: ["fi", "sv", "en", "fr"],
      substitution_notification_state: [
        "open",
        "filled",
        "withdrawn",
        "cancelled",
        "past",
      ],
      substitution_offer_response: ["offer", "decline"],
      substitution_reason: ["sick", "other"],
      substitution_request_status: ["open", "substituted", "withdrawn"],
      user_role: ["admin", "customer", "gamer", "gedu"],
      voice_room_mode: ["sogverse", "external", "none"],
    },
  },
} as const

